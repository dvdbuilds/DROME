import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Calendar from 'expo-calendar';
import { Platform } from 'react-native';

import { trackEvent } from './analytics';

const SETTINGS_KEY = 'drome_calendar_import_settings';
const STAGED_PREFIX = 'drome_calendar_import_staged';
const IMPORT_WINDOW_DAYS = 14;
const MAX_EVENTS_PER_IMPORT = 80;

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

function duplicateKey({ provider = 'device', calendarId, eventId, startDate }) {
  return [
    provider,
    safeString(calendarId, 120) || 'unknown_calendar',
    safeString(eventId, 120) || 'unknown_event',
    eventStartKey(startDate),
  ].join(':');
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

function hasAny(text, patterns) {
  return patterns.some((pattern) => pattern.test(text));
}

export function suggestCalendarImportType(item = {}) {
  const title = String(item.title ?? '').trim().toLowerCase();
  const recurring = Boolean(item.is_recurring || item.recurrence_summary);

  if (
    hasAny(title, [
      /\bbirthday\b/,
      /\bholiday\b/,
      /\bout of office\b/,
      /\booo\b/,
      /\bbusy\b/,
      /\bunavailable\b/,
    ])
  ) {
    return 'ignore';
  }

  if (
    recurring &&
    hasAny(title, [
      /\bgym\b/,
      /\bworkout\b/,
      /\bclass\b/,
      /\bstudy\b/,
      /\bpractice\b/,
      /\blesson\b/,
    ])
  ) {
    return 'rhythm';
  }

  if (
    hasAny(title, [
      /\bsubmit\b/,
      /\bdeadline\b/,
      /\bdue\b/,
      /\bassignment\b/,
      /\bexam\b/,
      /\btest\b/,
      /\bpresentation\b/,
    ])
  ) {
    return 'task';
  }

  if (
    hasAny(title, [
      /\bclass\b/,
      /\bmeeting\b/,
      /\bstudy group\b/,
      /\bappointment\b/,
      /\bexam\b/,
    ])
  ) {
    return 'reminder';
  }

  if (
    hasAny(title, [
      /\bstudy\b/,
      /\bfocus\b/,
      /\bwork block\b/,
      /\bproject time\b/,
      /\bdeep work\b/,
    ])
  ) {
    return 'execution_window';
  }

  return 'pending';
}

function sanitizeCalendarEvent(event = {}, calendar = null) {
  const title = safeString(event.title || 'Untitled calendar item');
  const startDate = asDate(event.startDate ?? event.start_date);
  const endDate = asDate(event.endDate ?? event.end_date);
  const recurrence = recurrenceSummary(event);
  const calendarId = safeString(event.calendarId ?? calendar?.id, 120);
  const eventId = safeString(event.id ?? event.eventIdentifier, 120);
  const staged = {
    id: duplicateKey({
      provider: 'device',
      calendarId,
      eventId,
      startDate,
    }),
    provider: 'device',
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

  staged.suggested_type = suggestCalendarImportType(staged);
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
    return { ok: false, reason: 'calendar_unavailable', status: 'unavailable' };
  }

  try {
    const permission = await Calendar.getCalendarPermissionsAsync();
    const status = normalizeStatus(permission?.status);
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
    return { ok: false, reason: 'calendar_unavailable', status: 'unavailable' };
  }

  try {
    trackEvent('calendar_import_permission_requested');
    const permission = await Calendar.requestCalendarPermissionsAsync();
    const status = normalizeStatus(permission?.status);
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
  return Array.isArray(items) ? items : [];
}

export async function saveStagedCalendarImports(userId, imports = []) {
  if (!userId) return [];
  const existing = await getStagedCalendarImports(userId);
  const byId = new Map(existing.map((item) => [item.id, item]));

  imports.forEach((item) => {
    const existingItem = byId.get(item.id);
    if (existingItem?.status && existingItem.status !== 'pending') {
      byId.set(item.id, {
        ...existingItem,
        ...item,
        status: existingItem.status,
        reviewed_at: existingItem.reviewed_at ?? null,
      });
    } else {
      byId.set(item.id, {
        ...(existingItem ?? {}),
        ...item,
        status: existingItem?.status ?? item.status ?? 'pending',
      });
    }
  });

  const next = [...byId.values()].sort((a, b) => new Date(a.start_at ?? 0) - new Date(b.start_at ?? 0));
  await writeJson(stagedKey(userId), next);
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

export async function importUpcomingCalendarItems({ userId, days = IMPORT_WINDOW_DAYS } = {}) {
  if (!userId) return { ok: false, reason: 'missing_user' };

  const permission = await getCalendarImportPermissionStatus();
  if (!permission.granted) {
    return { ok: false, reason: 'permission_needed', staged: await getStagedCalendarImports(userId) };
  }

  try {
    const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
    const readableCalendars = (calendars ?? []).filter((calendar) => calendar?.id);
    const calendarIds = readableCalendars.map((calendar) => calendar.id);
    if (calendarIds.length === 0) {
      return { ok: true, importedCount: 0, stagedCount: 0, staged: [] };
    }

    const start = new Date();
    const end = new Date();
    end.setDate(end.getDate() + Math.max(1, Math.min(30, Number(days) || IMPORT_WINDOW_DAYS)));
    const events = await Calendar.getEventsAsync(calendarIds, start, end);
    const calendarById = new Map(readableCalendars.map((calendar) => [calendar.id, calendar]));
    const sanitized = (events ?? [])
      .slice(0, MAX_EVENTS_PER_IMPORT)
      .map((event) => sanitizeCalendarEvent(event, calendarById.get(event.calendarId)))
      .filter((item) => item.event_id && item.start_at);
    const staged = await saveStagedCalendarImports(userId, sanitized);
    await updateCalendarImportSettings({
      enabled: true,
      permission_status: 'granted',
      last_imported_at: new Date().toISOString(),
    });
    trackEvent('calendar_import_completed', {
      import_count: sanitized.length,
      staged_count: staged.filter((item) => item.status === 'pending').length,
      window_days: Math.max(1, Math.min(30, Number(days) || IMPORT_WINDOW_DAYS)),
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

