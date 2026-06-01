import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Calendar from 'expo-calendar';
import { Platform } from 'react-native';

import { trackEvent } from './analytics';
import { applyRuleBasedCalendarBatchPlanning, classifyCalendarItem } from './calendarConversionRules';

const SETTINGS_KEY = 'drome_calendar_import_settings';
const STAGED_PREFIX = 'drome_calendar_import_staged';
const IMPORT_WINDOW_DAYS = 14;
const MAX_IMPORT_WINDOW_DAYS = 90;
const MAX_ITEMS_PER_IMPORT = 80;

function devCalendarLog(step, details = {}) {
  if (__DEV__) {
    console.log(`[calendar-import] ${step}`, details);
  }
}

function calendarMethodAvailability() {
  return {
    isAvailableAsync: typeof Calendar.isAvailableAsync,
    getCalendarsAsync: typeof Calendar.getCalendarsAsync,
    getEventsAsync: typeof Calendar.getEventsAsync,
    requestCalendarPermissionsAsync: typeof Calendar.requestCalendarPermissionsAsync,
    getCalendarPermissionsAsync: typeof Calendar.getCalendarPermissionsAsync,
    getRemindersAsync: typeof Calendar.getRemindersAsync,
    requestRemindersPermissionsAsync: typeof Calendar.requestRemindersPermissionsAsync,
    getRemindersPermissionsAsync: typeof Calendar.getRemindersPermissionsAsync,
  };
}

function summarizeCalendarForDebug(calendar = {}) {
  return {
    id: calendar.id ?? null,
    title: safeString(calendar.title ?? calendar.name, 80) || null,
    type: calendar.type ?? null,
    source: calendar.source
      ? {
          name: safeString(calendar.source.name, 80) || null,
          type: calendar.source.type ?? null,
        }
      : null,
    isPrimary: calendar.isPrimary ?? null,
    allowsModifications: calendar.allowsModifications ?? null,
  };
}

function summarizeCalendarItemForDebug(item = {}) {
  return {
    id: item.id ?? item.item_id ?? null,
    title: safeString(item.title, 80) || null,
    start: item.startDate ?? item.start_at ?? null,
    end: item.endDate ?? item.end_at ?? null,
    itemType: item.itemType ?? item.item_type ?? null,
  };
}

function stagedKey(userId) {
  return `${STAGED_PREFIX}_${userId}`;
}

function normalizeStatus(status) {
  const normalized = String(status ?? '').toLowerCase();
  if (normalized === 'granted') return 'granted';
  if (normalized === 'denied') return 'denied';
  if (normalized === 'limited') return 'limited';
  if (normalized === 'undetermined') return 'unknown';
  return normalized || 'unknown';
}

function safeString(value, maxLength = 140) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function asDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function eventStartKey(value) {
  const date = asDate(value);
  return date ? date.toISOString() : 'unknown_start';
}

function duplicateKey({ provider = 'device', itemType = 'event', calendarId, itemId, startDate }) {
  return [
    provider,
    safeString(itemType, 40) || 'unknown_type',
    safeString(calendarId, 120) || 'unknown_calendar',
    safeString(itemId, 120) || 'unknown_item',
    eventStartKey(startDate),
  ].join(':');
}

function ensureStagedItemId(item = {}) {
  return (
    item.id ||
    duplicateKey({
      provider: item.provider ?? 'device',
      itemType: item.itemType ?? item.item_type ?? 'unknown',
      calendarId: item.calendar_id ?? item.calendarId,
      itemId: item.item_id ?? item.event_id ?? item.reminder_id,
      startDate: item.start_at ?? item.startDate,
    })
  );
}

function recurrenceSummary(event = {}) {
  const recurrence = event.recurrenceRule ?? event.recurrenceRules ?? null;
  if (!recurrence) return null;
  if (typeof recurrence === 'string') return safeString(recurrence, 120);
  if (Array.isArray(recurrence)) return recurrence.length ? 'recurring' : null;
  if (typeof recurrence === 'object') {
    const frequency = recurrence.frequency ?? recurrence.freq ?? recurrence.type ?? null;
    const interval = recurrence.interval ?? null;
    return [frequency ? `frequency:${frequency}` : 'recurring', interval ? `interval:${interval}` : null]
      .filter(Boolean)
      .join(',');
  }
  return 'recurring';
}

export function suggestCalendarImportType(item = {}) {
  return classifyCalendarItem(item).type;
}

function suggestionPayloadKey(type) {
  if (type === 'task') return 'task';
  if (type === 'rhythm') return 'rhythm';
  if (type === 'reminder') return 'reminder';
  if (type === 'social_reminder') return 'social_reminder';
  if (type === 'execution_window') return 'execution_window';
  return null;
}

function ensureCalendarSuggestion(item = {}) {
  const type = String(item.suggested_type ?? '').trim();
  const payloadKey = suggestionPayloadKey(type);
  const hasCompleteSuggestion =
    (type === 'ignore' || (payloadKey && item.suggested_payload?.[payloadKey])) &&
    item.suggestion_reason &&
    item.suggestion_confidence;

  if (hasCompleteSuggestion) {
    return item;
  }

  const suggestion = classifyCalendarItem(item);
  return {
    ...item,
    suggested_type: suggestion.type,
    suggestion_confidence: suggestion.confidence,
    suggestion_reason: suggestion.reason,
    suggested_payload: suggestion.payload,
  };
}

function looksLikeBirthday(title = '', calendar = null) {
  const text = `${safeString(title)} ${safeString(calendar?.title)} ${safeString(calendar?.type)} ${safeString(
    calendar?.source?.type,
  )}`.toLowerCase();
  return /\b(birthday|birthdays|bday)\b/.test(text);
}

function detectCalendarEventItemType(event = {}, calendar = null) {
  if (looksLikeBirthday(event.title, calendar)) return 'birthday';
  return 'event';
}

function sanitizeCalendarEvent(event = {}, calendar = null) {
  const title = safeString(event.title || 'Untitled calendar item');
  const startDate = asDate(event.startDate ?? event.start_date);
  const endDate = asDate(event.endDate ?? event.end_date);
  const recurrence = recurrenceSummary(event);
  const calendarId = safeString(event.calendarId ?? calendar?.id, 120);
  const eventId = safeString(event.id ?? event.eventIdentifier, 120);
  const itemType = detectCalendarEventItemType(event, calendar);
  const staged = {
    id: duplicateKey({
      provider: 'device',
      itemType,
      calendarId,
      itemId: eventId,
      startDate,
    }),
    provider: 'device',
    itemType,
    item_id: eventId,
    calendar_id: calendarId,
    calendar_title: safeString(calendar?.title, 80) || null,
    event_id: eventId,
    title,
    start_at: startDate?.toISOString() ?? null,
    end_at: endDate?.toISOString() ?? null,
    all_day: Boolean(event.allDay),
    recurrence_summary: recurrence,
    is_recurring: Boolean(recurrence),
    time_zone: safeString(event.timeZone ?? event.timeZoneId, 80) || null,
    last_modified_at: asDate(event.lastModifiedDate ?? event.lastModifiedAt)?.toISOString() ?? null,
    status: 'pending',
    suggested_type: null,
    imported_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const suggestion = classifyCalendarItem(staged);
  staged.suggested_type = suggestion.type;
  staged.suggestion_confidence = suggestion.confidence;
  staged.suggestion_reason = suggestion.reason;
  staged.suggested_payload = suggestion.payload;
  return staged;
}

function sanitizeCalendarReminder(reminder = {}, calendar = null) {
  const title = safeString(reminder.title || 'Untitled reminder');
  const startDate = asDate(reminder.dueDate ?? reminder.startDate ?? reminder.start_date ?? reminder.due_date);
  const endDate = asDate(reminder.dueDate ?? reminder.endDate ?? reminder.end_date);
  const calendarId = safeString(reminder.calendarId ?? calendar?.id, 120);
  const reminderId = safeString(reminder.id ?? reminder.reminderIdentifier, 120);
  const staged = {
    id: duplicateKey({
      provider: 'device',
      itemType: 'reminder',
      calendarId,
      itemId: reminderId,
      startDate,
    }),
    provider: 'device',
    itemType: 'reminder',
    item_id: reminderId,
    calendar_id: calendarId,
    calendar_title: safeString(calendar?.title, 80) || null,
    event_id: null,
    reminder_id: reminderId,
    title,
    start_at: startDate?.toISOString() ?? null,
    end_at: endDate?.toISOString() ?? null,
    all_day: Boolean(reminder.allDay),
    recurrence_summary: null,
    is_recurring: false,
    time_zone: safeString(reminder.timeZone ?? reminder.timeZoneId, 80) || null,
    last_modified_at: asDate(reminder.lastModifiedDate ?? reminder.lastModifiedAt)?.toISOString() ?? null,
    status: 'pending',
    suggested_type: null,
    imported_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const suggestion = classifyCalendarItem(staged);
  staged.suggested_type = suggestion.type;
  staged.suggestion_confidence = suggestion.confidence;
  staged.suggestion_reason = suggestion.reason;
  staged.suggested_payload = suggestion.payload;
  return staged;
}

async function readJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJson(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

export async function getCalendarImportSettings() {
  const settings = await readJson(SETTINGS_KEY, {});
  return {
    enabled: settings.enabled === true,
    permission_status: settings.permission_status ?? 'unknown',
    reminders_permission_status: settings.reminders_permission_status ?? 'unknown',
    last_imported_at: settings.last_imported_at ?? null,
  };
}

export async function updateCalendarImportSettings(patch = {}) {
  const current = await getCalendarImportSettings();
  const next = {
    ...current,
    ...patch,
    updated_at: new Date().toISOString(),
  };
  await writeJson(SETTINGS_KEY, next);
  return next;
}

export async function getCalendarImportPermissionStatus() {
  if (Platform.OS === 'web') {
    devCalendarLog('permission status skipped on web');
    return { ok: false, reason: 'calendar_unavailable', status: 'unavailable' };
  }

  try {
    devCalendarLog('permission status before check', {
      platform: Platform.OS,
      methods: calendarMethodAvailability(),
    });
    const permission = await Calendar.getCalendarPermissionsAsync();
    const status = normalizeStatus(permission?.status);
    devCalendarLog('permission status after check', {
      status,
      granted: status === 'granted',
      canAskAgain: permission?.canAskAgain ?? null,
    });
    await updateCalendarImportSettings({ permission_status: status, enabled: status === 'granted' });
    return { ok: true, status, granted: status === 'granted' };
  } catch (error) {
    if (__DEV__) {
      console.warn('[calendar-import] permission status skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'calendar_unavailable', status: 'unknown' };
  }
}

export async function requestCalendarImportPermission() {
  if (Platform.OS === 'web') {
    devCalendarLog('permission request skipped on web');
    return { ok: false, reason: 'calendar_unavailable', status: 'unavailable' };
  }

  try {
    trackEvent('calendar_import_permission_requested');
    devCalendarLog('permission request starting', {
      platform: Platform.OS,
      methods: calendarMethodAvailability(),
    });
    const permission = await Calendar.requestCalendarPermissionsAsync();
    const status = normalizeStatus(permission?.status);
    devCalendarLog('permission request finished', {
      status,
      granted: status === 'granted',
      canAskAgain: permission?.canAskAgain ?? null,
    });
    await updateCalendarImportSettings({ permission_status: status, enabled: status === 'granted' });
    trackEvent(status === 'granted' ? 'calendar_import_permission_granted' : 'calendar_import_permission_denied');
    return { ok: true, status, granted: status === 'granted' };
  } catch (error) {
    if (__DEV__) {
      console.warn('[calendar-import] permission request skipped:', error?.message ?? error);
    }
    await updateCalendarImportSettings({ permission_status: 'unknown', enabled: false });
    return { ok: false, reason: 'calendar_unavailable', status: 'unknown' };
  }
}

export async function getStagedCalendarImports(userId) {
  if (!userId) return [];
  const items = await readJson(stagedKey(userId), []);
  if (!Array.isArray(items)) return [];
  const staged = items.map((item) =>
    ensureCalendarSuggestion({
      ...item,
      id: ensureStagedItemId(item),
      status:
        item.status === 'ignored' || item.status === 'removed' || item.status === 'calendar_only'
          ? 'pending'
          : item.status ?? 'pending',
    }),
  );
  devCalendarLog('get staged imports result', {
    count: staged.length,
    pendingCount: staged.filter((item) => item.status === 'pending').length,
    convertedCount: staged.filter((item) => item.status === 'converted').length,
    keys: staged.map((item) => item.id),
  });
  return staged;
}

export async function saveStagedCalendarImports(userId, imports = []) {
  if (!userId) return [];
  const existing = await getStagedCalendarImports(userId);
  const byId = new Map(existing.map((item) => [item.id, item]));
  const existingConvertedKeys = existing.filter((item) => item.status === 'converted').map((item) => item.id);
  let insertedCount = 0;
  let updatedCount = 0;
  let convertedPreservedCount = 0;

  imports.forEach((item) => {
    const itemWithId = ensureCalendarSuggestion({ ...item, id: ensureStagedItemId(item) });
    const existingItem = byId.get(itemWithId.id);
    if (existingItem?.status === 'converted') {
      convertedPreservedCount += 1;
      byId.set(itemWithId.id, {
        ...existingItem,
        ...itemWithId,
        status: 'converted',
        reviewed_at: existingItem.reviewed_at ?? null,
      });
    } else {
      if (existingItem) {
        updatedCount += 1;
      } else {
        insertedCount += 1;
      }
      byId.set(itemWithId.id, {
        ...(existingItem ?? {}),
        ...itemWithId,
        status: itemWithId.status ?? 'pending',
      });
    }
  });

  const next = [...byId.values()].sort((a, b) => new Date(a.start_at ?? 0) - new Date(b.start_at ?? 0));
  await writeJson(stagedKey(userId), next);
  devCalendarLog('staged imports saved', {
    incomingCount: imports.length,
    existingCount: existing.length,
    existingConvertedCount: existingConvertedKeys.length,
    existingConvertedKeys,
    insertedCount,
    updatedCount,
    convertedPreservedCount,
    finalCount: next.length,
    pendingCount: next.filter((item) => item.status === 'pending').length,
  });
  return next;
}

export async function updateStagedCalendarImport(userId, itemId, patch = {}) {
  const items = await getStagedCalendarImports(userId);
  const next = items.map((item) =>
    item.id === itemId
      ? {
          ...item,
          ...patch,
          updated_at: new Date().toISOString(),
          reviewed_at: patch.status && patch.status !== 'pending' ? new Date().toISOString() : item.reviewed_at,
        }
      : item,
  );
  await writeJson(stagedKey(userId), next);
  return next;
}

export async function removeStagedCalendarImport(userId, itemId) {
  if (!userId || !itemId) return [];
  const items = await getStagedCalendarImports(userId);
  const next = items.filter((item) => item.id !== itemId);
  await writeJson(stagedKey(userId), next);
  return next;
}

export async function resetCalendarImportTestState(userId) {
  if (!userId) return { ok: false, reason: 'missing_user' };
  await AsyncStorage.removeItem(stagedKey(userId));
  devCalendarLog('test state reset', { userId: 'current_user' });
  return { ok: true };
}

async function importDeviceEvents(start, end) {
  devCalendarLog('event import starting', {
    start: start?.toISOString?.() ?? start,
    end: end?.toISOString?.() ?? end,
    methods: calendarMethodAvailability(),
  });
  const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const readableCalendars = (calendars ?? []).filter((calendar) => calendar?.id);
  const calendarIds = readableCalendars.map((calendar) => calendar.id);
  devCalendarLog('event calendars returned', {
    count: readableCalendars.length,
    calendars: readableCalendars.map(summarizeCalendarForDebug),
  });
  if (calendarIds.length === 0) return [];

  const events = await Calendar.getEventsAsync(calendarIds, start, end);
  devCalendarLog('events returned', {
    count: events?.length ?? 0,
    events: (events ?? []).slice(0, MAX_ITEMS_PER_IMPORT).map(summarizeCalendarItemForDebug),
  });
  const calendarById = new Map(readableCalendars.map((calendar) => [calendar.id, calendar]));
  const normalized = (events ?? [])
    .slice(0, MAX_ITEMS_PER_IMPORT)
    .map((event) => sanitizeCalendarEvent(event, calendarById.get(event.calendarId)))
    .filter((item) => item.item_id && item.start_at);
  devCalendarLog('events normalized', {
    count: normalized.length,
    keys: normalized.map((item) => item.id),
    itemTypes: normalized.map((item) => item.itemType),
  });
  return normalized;
}

async function requestReminderImportPermissionIfAvailable() {
  if (Platform.OS !== 'ios') {
    return { ok: false, reason: 'reminders_unavailable', status: 'unavailable', granted: false };
  }

  try {
    let permission = await Calendar.getRemindersPermissionsAsync();
    let status = normalizeStatus(permission?.status);
    if (status !== 'granted') {
      permission = await Calendar.requestRemindersPermissionsAsync();
      status = normalizeStatus(permission?.status);
    }

    await updateCalendarImportSettings({ reminders_permission_status: status });
    return { ok: true, status, granted: status === 'granted' };
  } catch (error) {
    if (__DEV__) {
      console.warn('[calendar-import] reminder permission skipped:', error?.message ?? error);
    }
    await updateCalendarImportSettings({ reminders_permission_status: 'unavailable' });
    return { ok: false, reason: 'reminders_unavailable', status: 'unavailable', granted: false };
  }
}

async function importDeviceReminders(start, end) {
  const permission = await requestReminderImportPermissionIfAvailable();
  if (!permission.granted) {
    devCalendarLog('reminder import skipped by permission', {
      status: permission.status,
      reason: permission.reason ?? null,
    });
    return { items: [], status: permission.status, skipped: true };
  }

  try {
    const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.REMINDER);
    const readableCalendars = (calendars ?? []).filter((calendar) => calendar?.id);
    const calendarIds = readableCalendars.map((calendar) => calendar.id);
    devCalendarLog('reminder calendars returned', {
      count: readableCalendars.length,
      calendars: readableCalendars.map(summarizeCalendarForDebug),
    });
    if (calendarIds.length === 0) return { items: [], status: 'granted', skipped: false };

    const reminders = await Calendar.getRemindersAsync(
      calendarIds,
      Calendar.ReminderStatus?.INCOMPLETE ?? 'incomplete',
      start,
      end,
    );
    devCalendarLog('reminders returned', { count: reminders?.length ?? 0 });
    const calendarById = new Map(readableCalendars.map((calendar) => [calendar.id, calendar]));
    const items = (reminders ?? [])
      .slice(0, MAX_ITEMS_PER_IMPORT)
      .map((reminder) => sanitizeCalendarReminder(reminder, calendarById.get(reminder.calendarId)))
      .filter((item) => item.item_id && item.start_at);
    devCalendarLog('reminders normalized', {
      count: items.length,
      keys: items.map((item) => item.id),
    });

    return { items, status: 'granted', skipped: false };
  } catch (error) {
    if (__DEV__) {
      console.warn('[calendar-import] reminder import skipped:', error?.message ?? error);
    }
    return { items: [], status: 'unavailable', skipped: true };
  }
}

export async function importUpcomingCalendarItems({ userId, days = IMPORT_WINDOW_DAYS } = {}) {
  if (!userId) return { ok: false, reason: 'missing_user' };
  const daysWindow = Math.max(1, Math.min(MAX_IMPORT_WINDOW_DAYS, Number(days) || IMPORT_WINDOW_DAYS));

  devCalendarLog('import requested', {
    hasUserId: Boolean(userId),
    days: daysWindow,
    platform: Platform.OS,
    methods: calendarMethodAvailability(),
  });
  const permission = await getCalendarImportPermissionStatus();
  if (!permission.granted) {
    devCalendarLog('import blocked by permission', permission);
    return { ok: false, reason: 'permission_needed', staged: await getStagedCalendarImports(userId) };
  }

  try {
    const nativeAvailable =
      typeof Calendar.isAvailableAsync === 'function' ? await Calendar.isAvailableAsync().catch(() => null) : null;
    const start = new Date();
    const end = new Date();
    end.setDate(end.getDate() + daysWindow);
    devCalendarLog('import date window', {
      nativeAvailable,
      start: start.toISOString(),
      end: end.toISOString(),
      daysWindow,
    });
    const eventItems = await importDeviceEvents(start, end);
    const reminderResult = await importDeviceReminders(start, end);
    // Google Tasks will require a separate Google Tasks API + OAuth integration later.
    const sanitized = applyRuleBasedCalendarBatchPlanning([...eventItems, ...reminderResult.items]).slice(
      0,
      MAX_ITEMS_PER_IMPORT,
    );
    devCalendarLog('items after normalization', {
      count: sanitized.length,
      keys: sanitized.map((item) => item.id),
      itemTypes: sanitized.map((item) => item.itemType),
    });
    const staged = await saveStagedCalendarImports(userId, sanitized);
    const stagedAfterSave = await getStagedCalendarImports(userId);
    devCalendarLog('import staged result', {
      incomingCount: sanitized.length,
      returnedStagedCount: staged.length,
      readBackCount: stagedAfterSave.length,
      activePendingCount: stagedAfterSave.filter((item) => item.status === 'pending').length,
    });
    await updateCalendarImportSettings({
      enabled: true,
      permission_status: 'granted',
      reminders_permission_status: reminderResult.status ?? 'unknown',
      last_imported_at: new Date().toISOString(),
    });
    trackEvent('calendar_import_completed', {
      import_count: sanitized.length,
      event_count: eventItems.length,
      reminder_count: reminderResult.items.length,
      staged_count: staged.filter((item) => item.status === 'pending').length,
      window_days: daysWindow,
    });
    return {
      ok: true,
      importedCount: sanitized.length,
      stagedCount: staged.length,
      staged,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[calendar-import] import skipped:', error?.message ?? error);
    }
    trackEvent('calendar_import_failed', { reason: 'import_error' });
    return { ok: false, reason: 'import_error', staged: await getStagedCalendarImports(userId) };
  }
}
