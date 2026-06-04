import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { supabase } from './supabase';
import { trackEvent, trackNotificationSent, trackNotificationTapped } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';

const DENIAL_KEY = 'notification_permission_denied_at';
const DENIAL_SESSION_KEY = 'notification_permission_denied_session_count';
const SESSION_COUNT_KEY = 'app_session_count';
const LAST_NUDGE_KEY = 'last_push_nudge_at';
const DAILY_CHECK_TASK = 'drome-daily-notification-check';
export const REMINDER_CHANNEL_ID = 'drome-reminders';
export const REMINDER_ACTION_CHANNEL_ID = 'drome-reminder-actions';
export const DROME_REMINDER_ACTION_CATEGORY_ID = 'drome-reminder-actions';
export const DROME_NOTIFICATION_ACTIONS = {
  start: 'DROME_REMINDER_START',
  later: 'DROME_REMINDER_LATER',
  open: 'DROME_REMINDER_OPEN',
};
const REMINDER_PREFS_KEY = 'drome_reminder_preferences';
const SCHEDULED_REMINDERS_KEY = 'drome_scheduled_reminders';
const PREFERRED_WORK_TIME_KEY = 'preferred_work_time';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

let notificationResponseSubscription = null;
let dailyCheckTaskDefined = false;
let dailyCheckRegistered = false;
let didTrackNotificationSession = false;
let reminderChannelReady = false;
let reminderActionCategoryReady = false;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
    priority: Notifications.AndroidNotificationPriority.HIGH,
  }),
});

async function getStoredNumber(key) {
  const raw = await AsyncStorage.getItem(key);
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

async function canAskAgainAfterDenial() {
  const deniedAtRaw = await AsyncStorage.getItem(DENIAL_KEY);
  if (!deniedAtRaw) {
    return true;
  }

  const deniedAt = new Date(deniedAtRaw).getTime();
  const sessionsAtDenial = await getStoredNumber(DENIAL_SESSION_KEY);
  const currentSessions = await getStoredNumber(SESSION_COUNT_KEY);
  const enoughTimePassed = Date.now() - deniedAt >= SEVEN_DAYS_MS;
  const enoughSessionsPassed = currentSessions - sessionsAtDenial >= 3;

  return enoughTimePassed && enoughSessionsPassed;
}

async function trackNotificationSession() {
  if (didTrackNotificationSession) {
    return;
  }

  didTrackNotificationSession = true;
  try {
    const currentSessions = await getStoredNumber(SESSION_COUNT_KEY);
    await AsyncStorage.setItem(SESSION_COUNT_KEY, String(currentSessions + 1));
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] session count skipped:', error?.message ?? error);
    }
  }
}

function getProjectId() {
  return (
    Constants.expoConfig?.extra?.eas?.projectId ??
    Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.projectId ??
    null
  );
}

function isPeakHour(userProfile, hour) {
  const peakHours = userProfile?.peak_hours;
  if (Array.isArray(peakHours)) {
    return peakHours.map(Number).includes(hour);
  }
  if (typeof peakHours === 'string') {
    return peakHours
      .split(',')
      .map((item) => Number(item.trim()))
      .includes(hour);
  }
  return false;
}

async function getDueTask(userId) {
  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .lte('due_date', new Date().toISOString())
    .order('due_date', { ascending: true })
    .limit(1);

  if (error) {
    throw error;
  }

  return data?.[0] ?? null;
}

async function getFallbackTask(userId) {
  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(1);

  if (error) {
    throw error;
  }

  return data?.[0] ?? null;
}

async function getLastActiveAt(userId) {
  const { data, error } = await supabase
    .from('users')
    .select('last_active_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data?.last_active_at ?? null;
}

async function hasRecentNudge(userId) {
  const lastNudgeRaw = await AsyncStorage.getItem(`${LAST_NUDGE_KEY}_${userId}`);
  if (!lastNudgeRaw) {
    return false;
  }

  return Date.now() - new Date(lastNudgeRaw).getTime() < FOUR_HOURS_MS;
}

async function markNudgeSent(userId) {
  await AsyncStorage.setItem(`${LAST_NUDGE_KEY}_${userId}`, new Date().toISOString());
}

function shouldSkipBackgroundRegistration() {
  if (Platform.OS === 'web') {
    return true;
  }
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

function permissionResult(raw) {
  return {
    ok: true,
    granted: Boolean(raw?.granted || raw?.status === 'granted'),
    status: raw?.status ?? 'undetermined',
    canAskAgain: raw?.canAskAgain ?? true,
  };
}

function reasonResult(reason, extra = {}) {
  return { ...extra, ok: false, reason };
}

function timeContextBucket(value) {
  const normalized = String(value ?? '').toLowerCase();
  if (['morning', 'afternoon', 'evening', 'night'].includes(normalized)) {
    return normalized;
  }
  return null;
}

function fallbackHourForPreferredTime(value) {
  switch (timeContextBucket(value)) {
    case 'morning':
      return 9;
    case 'afternoon':
      return 14;
    case 'evening':
      return 18;
    case 'night':
      return 21;
    default:
      return null;
  }
}

function parseTimeParts(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  return { hour, minute };
}

function nextDateForHour(hour, minute = 0) {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  if (date.getTime() <= Date.now() + 30 * 1000) {
    date.setDate(date.getDate() + 1);
  }
  return date;
}

function dateFromTaskTiming(task = {}, fallbackPreferredTime = null) {
  const dueDate = task.due_date ? new Date(task.due_date) : null;
  const dueDateValid = dueDate && !Number.isNaN(dueDate.getTime());
  const dueTime = parseTimeParts(task.due_time);

  if (dueDateValid && dueTime) {
    dueDate.setHours(dueTime.hour, dueTime.minute, 0, 0);
    return dueDate.getTime() > Date.now() + 30 * 1000 ? dueDate : null;
  }

  if (dueDateValid) {
    const preferredHour = fallbackHourForPreferredTime(task.preferred_time) ?? 9;
    dueDate.setHours(preferredHour, 0, 0, 0);
    return dueDate.getTime() > Date.now() + 30 * 1000 ? dueDate : null;
  }

  const preferredHour = fallbackHourForPreferredTime(task.preferred_time ?? fallbackPreferredTime);
  return preferredHour == null ? null : nextDateForHour(preferredHour);
}

function dateFromRhythmTiming(rhythm = {}, fallbackPreferredTime = null) {
  const scheduledTime = parseTimeParts(rhythm.scheduled_time);
  if (scheduledTime) {
    return nextDateForHour(scheduledTime.hour, scheduledTime.minute);
  }

  const preferredHour = fallbackHourForPreferredTime(rhythm.preferred_time ?? fallbackPreferredTime);
  return preferredHour == null ? null : nextDateForHour(preferredHour);
}

function cleanNotificationTitle(value, fallback = 'DROME reminder') {
  const title = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return fallback;
  return title.length > 72 ? `${title.slice(0, 69).trim()}...` : title;
}

function taskIdForNotification(task = {}) {
  return task.id ?? task.remote_id ?? task.local_id ?? task.data?.id ?? task.data?.local_id ?? null;
}

function rhythmIdForNotification(rhythm = {}) {
  return rhythm.id ?? rhythm.remote_id ?? rhythm.local_id ?? rhythm.data?.id ?? rhythm.data?.local_id ?? null;
}

function parseTaskDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTimeForNotification(value) {
  const parsed = parseTimeParts(value);
  if (!parsed) return null;
  const date = new Date();
  date.setHours(parsed.hour, parsed.minute, 0, 0);
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function dayLabelForNotification(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(date);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'tomorrow';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function startsLikeEvent(title) {
  return /\b(exam|test|quiz|class|lecture|meeting|interview|appointment|work|shift|presentation)\b/i.test(
    title ?? '',
  );
}

function isPrepForExam(title) {
  return /\b(study|prep|prepare|review)\b/i.test(title ?? '') && /\b(exam|test|quiz)\b/i.test(title ?? '');
}

function prepAnchorFromTitle(title) {
  const match = String(title ?? '').match(/^(?:prep|prepare|study|review)\s+for\s+(.+)$/i);
  return match?.[1] ? cleanNotificationTitle(match[1]) : null;
}

export function buildTaskNotificationContent(task = {}, context = {}) {
  const title = cleanNotificationTitle(task.title ?? task.data?.title);
  const dueDate = parseTaskDate(task.due_date ?? task.data?.due_date);
  const dueTime = formatTimeForNotification(task.due_time ?? task.data?.due_time);
  const dayLabel = dueDate ? dayLabelForNotification(dueDate) : null;
  const prepAnchor = context.anchorTitle ? cleanNotificationTitle(context.anchorTitle) : prepAnchorFromTitle(title);

  if (context.reason === 'planned_prep') {
    return {
      title,
      body: prepAnchor ? `You planned this before ${prepAnchor}.` : 'Good time to make progress on this.',
    };
  }

  if (prepAnchor) {
    return {
      title,
      body: `You planned this before ${prepAnchor}.`,
    };
  }

  if (isPrepForExam(title)) {
    return {
      title,
      body: 'Good time to make progress before the exam.',
    };
  }

  if (dueDate && dueTime) {
    const verb = startsLikeEvent(title) ? 'Starts' : 'Due';
    return {
      title,
      body: `${verb} ${dayLabel ?? 'soon'} at ${dueTime}.`,
    };
  }

  if (dueDate) {
    return {
      title,
      body: `Due ${dayLabel ?? 'soon'}.`,
    };
  }

  return {
    title,
    body: context.body ?? 'This is a good time to start before it becomes urgent.',
  };
}

export function buildRhythmNotificationContent(rhythm = {}, context = {}) {
  const title = cleanNotificationTitle(rhythm.title ?? rhythm.data?.title, 'Your rhythm');
  return {
    title,
    body: context.isDue ? 'Your rhythm is ready.' : 'Good moment to keep it moving.',
  };
}

function notificationKey(prefix, entity) {
  const id = entity?.id ?? entity?.remote_id ?? entity?.local_id ?? null;
  return id ? `${prefix}:${id}` : null;
}

function notificationTypeFromKey(key) {
  if (key?.startsWith('rhythm:')) return 'rhythm_reminder';
  if (key?.startsWith('task:')) return 'task_reminder';
  return 'drome_reminder';
}

function normalizeTrigger(trigger, channelId = REMINDER_CHANNEL_ID) {
  if (!trigger) {
    return null;
  }

  const withChannel = (value) =>
    Platform.OS === 'android' && value && typeof value === 'object'
      ? { ...value, channelId: value.channelId ?? channelId }
      : value;

  const triggerTypes = Notifications.SchedulableTriggerInputTypes ?? {};
  if (trigger instanceof Date) {
    return withChannel(
      triggerTypes.DATE ? { type: triggerTypes.DATE, date: trigger } : trigger,
    );
  }

  if (typeof trigger === 'object') {
    if (trigger.date instanceof Date || typeof trigger.date === 'string') {
      const date = trigger.date instanceof Date ? trigger.date : new Date(trigger.date);
      return withChannel(triggerTypes.DATE ? { ...trigger, type: triggerTypes.DATE, date } : trigger);
    }
    if (Number.isFinite(Number(trigger.seconds))) {
      return withChannel(
        triggerTypes.TIME_INTERVAL
          ? {
              ...trigger,
              type: triggerTypes.TIME_INTERVAL,
              seconds: Math.max(1, Number(trigger.seconds)),
            }
          : trigger,
      );
    }
  }

  return withChannel(trigger);
}

function triggerFromDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return null;
  }

  if (date.getTime() <= Date.now() + 30 * 1000) {
    return null;
  }

  return normalizeTrigger({ date });
}

async function readReminderRegistry() {
  try {
    const raw = await AsyncStorage.getItem(SCHEDULED_REMINDERS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeReminderRegistry(registry) {
  await AsyncStorage.setItem(SCHEDULED_REMINDERS_KEY, JSON.stringify(registry ?? {}));
}

async function rememberScheduledNotification(key, notificationId) {
  if (!key || !notificationId) {
    return;
  }

  const registry = await readReminderRegistry();
  registry[key] = notificationId;
  await writeReminderRegistry(registry);
}

async function removeScheduledNotificationKey(key) {
  if (!key) {
    return;
  }

  const registry = await readReminderRegistry();
  delete registry[key];
  await writeReminderRegistry(registry);
}

async function cancelRegisteredNotification(key) {
  const registry = await readReminderRegistry();
  const notificationId = registry[key];
  if (notificationId) {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
    delete registry[key];
    await writeReminderRegistry(registry);
  }
}

function safeNotificationData(data = {}) {
  return Object.fromEntries(
    Object.entries(data).filter(([key, value]) => {
      const normalizedKey = String(key).toLowerCase();
      return (
        value !== undefined &&
        value !== null &&
        !['title', 'text', 'body', 'message', 'commitment', 'display_name'].includes(normalizedKey)
      );
    }),
  );
}

function shouldUseReminderActions(data = {}) {
  return ['task_reminder', 'rhythm_reminder', 'nearby_reminder', 'dev_test_reminder'].includes(String(data?.type ?? ''));
}

async function ensureReminderActionCategory() {
  if (reminderActionCategoryReady || Platform.OS === 'web') {
    return { ok: true, skipped: Platform.OS === 'web' };
  }

  try {
    await Notifications.setNotificationCategoryAsync(DROME_REMINDER_ACTION_CATEGORY_ID, [
      {
        identifier: DROME_NOTIFICATION_ACTIONS.start,
        buttonTitle: 'Start',
        options: { opensAppToForeground: true },
      },
      {
        identifier: DROME_NOTIFICATION_ACTIONS.later,
        buttonTitle: 'Later',
        options: { opensAppToForeground: false },
      },
      {
        identifier: DROME_NOTIFICATION_ACTIONS.open,
        buttonTitle: 'Open DROME',
        options: { opensAppToForeground: true },
      },
    ]);
    reminderActionCategoryReady = true;
    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] action category skipped:', error?.message ?? error);
    }
    return reasonResult('action_category_error');
  }
}

export async function requestNotificationPermission() {
  try {
    trackEvent('notification_permission_requested');
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) {
      trackEvent('notification_permission_granted', { source: 'existing' });
      await updateReminderPreferences({ reminders_enabled: true });
      await ensureReminderNotificationChannel();
      return permissionResult(current);
    }

    const isDenied = current.status === 'denied' || current.canAskAgain === false;
    if (isDenied && !(await canAskAgainAfterDenial())) {
      trackEvent('notification_permission_denied', { reason: 'recently_denied' });
      await updateReminderPreferences({ reminders_enabled: false });
      return reasonResult('recently_denied', permissionResult(current));
    }

    const next = await Notifications.requestPermissionsAsync();
    if (!next.granted) {
      await AsyncStorage.setItem(DENIAL_KEY, new Date().toISOString());
      await AsyncStorage.setItem(
        DENIAL_SESSION_KEY,
        String(await getStoredNumber(SESSION_COUNT_KEY)),
      );
      trackEvent('notification_permission_denied', { reason: next.status ?? 'denied' });
      await updateReminderPreferences({ reminders_enabled: false });
      return reasonResult('permission_denied', permissionResult(next));
    }

    trackEvent('notification_permission_granted', { source: 'request' });
    await updateReminderPreferences({ reminders_enabled: true });
    await ensureReminderNotificationChannel();
    return permissionResult(next);
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] permission request skipped:', error?.message ?? error);
    }
    return reasonResult('permission_error', { message: error?.message ?? 'Could not request notifications.' });
  }
}

export async function getNotificationPermissionStatus() {
  try {
    const status = await Notifications.getPermissionsAsync();
    return permissionResult(status);
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] permission status skipped:', error?.message ?? error);
    }
    return reasonResult('permission_status_error', {
      message: error?.message ?? 'Could not read notification permission.',
    });
  }
}

export async function ensureReminderNotificationChannel() {
  await ensureReminderActionCategory().catch(() => null);

  if (Platform.OS !== 'android') {
    return { ok: true, skipped: true };
  }

  if (reminderChannelReady) {
    return { ok: true };
  }

  try {
    await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL_ID, {
      name: 'DROME Reminders',
      importance: Notifications.AndroidImportance.DEFAULT,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#F7F5F2',
    });
    await Notifications.setNotificationChannelAsync(REMINDER_ACTION_CHANNEL_ID, {
      name: 'DROME Reminder Actions',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#F7F5F2',
    });
    reminderChannelReady = true;
    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] reminder channel skipped:', error?.message ?? error);
    }
    return reasonResult('channel_error', {
      message: error?.message ?? 'Could not create notification channel.',
    });
  }
}

export async function getReminderPreferences() {
  const permission = await getNotificationPermissionStatus();
  let stored = {};

  try {
    const raw = await AsyncStorage.getItem(REMINDER_PREFS_KEY);
    stored = raw ? JSON.parse(raw) : {};
  } catch {
    stored = {};
  }

  const preferredWorkTime =
    stored.preferred_work_time ??
    timeContextBucket(await AsyncStorage.getItem(PREFERRED_WORK_TIME_KEY)) ??
    null;

  return {
    reminders_enabled: stored.reminders_enabled ?? Boolean(permission.ok && permission.granted),
    preferred_work_time: preferredWorkTime,
    quiet_hours_start: stored.quiet_hours_start ?? null,
    quiet_hours_end: stored.quiet_hours_end ?? null,
    rhythm_reminders_enabled: stored.rhythm_reminders_enabled ?? true,
    task_reminders_enabled: stored.task_reminders_enabled ?? true,
  };
}

export async function updateReminderPreferences(nextPreferences = {}) {
  const current = await getReminderPreferences().catch(() => ({
    reminders_enabled: false,
    preferred_work_time: null,
    quiet_hours_start: null,
    quiet_hours_end: null,
    rhythm_reminders_enabled: true,
    task_reminders_enabled: true,
  }));
  const merged = {
    ...current,
    ...nextPreferences,
    preferred_work_time:
      nextPreferences.preferred_work_time === undefined
        ? current.preferred_work_time
        : timeContextBucket(nextPreferences.preferred_work_time),
  };
  await AsyncStorage.setItem(REMINDER_PREFS_KEY, JSON.stringify(merged));
  return merged;
}

export async function areRemindersEnabled() {
  const preferences = await getReminderPreferences();
  return preferences.reminders_enabled === true;
}

export async function areTaskRemindersEnabled() {
  const preferences = await getReminderPreferences();
  return preferences.reminders_enabled === true && preferences.task_reminders_enabled === true;
}

export async function areRhythmRemindersEnabled() {
  const preferences = await getReminderPreferences();
  return preferences.reminders_enabled === true && preferences.rhythm_reminders_enabled === true;
}

export async function scheduleLocalNotification({ title, body, trigger, data = {} } = {}) {
  if (!title || !body) {
    return reasonResult('missing_content');
  }

  const permission = await getNotificationPermissionStatus();
  if (!permission.ok || !permission.granted) {
    return reasonResult('permission_denied');
  }

  try {
    const useActions = shouldUseReminderActions(data);
    if (useActions) {
      const category = await ensureReminderActionCategory();
      if (!category.ok && __DEV__) {
        console.warn('[notifications] action category unavailable for reminder');
      }
    }

    const channel = await ensureReminderNotificationChannel();
    if (!channel.ok) {
      return channel;
    }

    const channelId = useActions ? REMINDER_ACTION_CHANNEL_ID : REMINDER_CHANNEL_ID;
    const normalizedTrigger =
      !trigger && useActions && Platform.OS === 'android'
        ? normalizeTrigger({ seconds: 1 }, channelId)
        : normalizeTrigger(trigger, channelId);
    if (trigger && !normalizedTrigger) {
      return reasonResult('invalid_trigger');
    }

    const categoryIdentifier = useActions ? DROME_REMINDER_ACTION_CATEGORY_ID : undefined;
    const id = await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: 'default',
        categoryIdentifier,
        priority: useActions ? Notifications.AndroidNotificationPriority.HIGH : Notifications.AndroidNotificationPriority.DEFAULT,
        color: '#4E8BFF',
        autoDismiss: true,
        data: {
          source: 'drome',
          channelId,
          ...safeNotificationData(data),
        },
      },
      trigger: normalizedTrigger,
    });
    trackEvent('drome_notification_scheduled', {
      reminder_type: data?.type ?? 'local',
      has_trigger: Boolean(normalizedTrigger),
    });
    return { ok: true, id };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] schedule failed:', error?.message ?? error);
    }
    return reasonResult('schedule_failed', {
      message: error?.message ?? 'Could not schedule notification.',
    });
  }
}

export async function cancelNotification(notificationId) {
  if (!notificationId) {
    return reasonResult('missing_notification_id');
  }

  try {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
    const registry = await readReminderRegistry();
    const matchingKey = Object.entries(registry).find(([, id]) => id === notificationId)?.[0];
    if (matchingKey) {
      await removeScheduledNotificationKey(matchingKey);
    }
    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] cancel failed:', error?.message ?? error);
    }
    return reasonResult('cancel_failed', { message: error?.message ?? 'Could not cancel reminder.' });
  }
}

export async function cancelNotificationsByPrefix(prefix) {
  if (!prefix) {
    return reasonResult('missing_prefix');
  }

  try {
    const registry = await readReminderRegistry();
    const matches = Object.entries(registry).filter(([key]) => key.startsWith(prefix));
    await Promise.all(
      matches.map(([, id]) => Notifications.cancelScheduledNotificationAsync(id).catch(() => null)),
    );
    for (const [key] of matches) {
      delete registry[key];
    }
    await writeReminderRegistry(registry);
    return { ok: true, cancelledCount: matches.length };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] cancel by prefix failed:', error?.message ?? error);
    }
    return reasonResult('cancel_prefix_failed', {
      message: error?.message ?? 'Could not cancel reminders.',
    });
  }
}

export async function cancelAllDromeNotifications() {
  try {
    const registry = await readReminderRegistry();
    await Promise.all(
      Object.values(registry).map((id) =>
        Notifications.cancelScheduledNotificationAsync(id).catch(() => null),
      ),
    );
    await writeReminderRegistry({});
    return { ok: true, cancelledCount: Object.keys(registry).length };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] cancel all failed:', error?.message ?? error);
    }
    return reasonResult('cancel_all_failed', {
      message: error?.message ?? 'Could not cancel reminders.',
    });
  }
}

export async function openNotificationSettingsIfAvailable() {
  try {
    if (typeof Linking.openSettings === 'function') {
      await Linking.openSettings();
      return { ok: true };
    }
    return reasonResult('settings_unavailable');
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] settings open failed:', error?.message ?? error);
    }
    return reasonResult('settings_error', {
      message: error?.message ?? 'Could not open notification settings.',
    });
  }
}

export async function registerPushToken(userId) {
  if (!userId) {
    return { ok: false, message: 'Missing user id.' };
  }

  try {
    const permissions = await Notifications.getPermissionsAsync();
    if (!permissions.granted) {
      return { ok: false, message: 'Notification permission is not granted.' };
    }

    const projectId = getProjectId();
    const tokenResponse = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const pushToken = tokenResponse.data;

    const { error } = await supabase
      .from('users')
      .update({ push_token: pushToken })
      .eq('id', userId);

    if (error) {
      throw error;
    }

    return { ok: true, pushToken };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] push token registration skipped:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Could not register push token.' };
  }
}

export async function shouldSendNudge(userId, userProfile = null) {
  if (!userId) {
    return false;
  }

  try {
    if (await hasRecentNudge(userId)) {
      return false;
    }

    const currentHour = new Date().getHours();
    const lastActiveAt = await getLastActiveAt(userId);
    const inactiveFor30 =
      lastActiveAt && Date.now() - new Date(lastActiveAt).getTime() >= 30 * 60 * 1000;
    // TODO: Replace app inactivity fallback with true phone idle signal if Expo exposes it safely.
    const dueTask = await getDueTask(userId);
    const inPeakHour = isPeakHour(userProfile, currentHour);

    return Boolean(inactiveFor30 || dueTask || inPeakHour);
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] shouldSendNudge failed:', error?.message ?? error);
    }
    return false;
  }
}

export function generateNudgeCopy(
  task,
  userProfile = null,
  isPremium = false,
  hour = new Date().getHours(),
) {
  const title = cleanNotificationTitle(task?.title, 'DROME reminder');

  if (!isPremium) {
    return {
      title,
      body: 'Good moment to start.',
    };
  }

  if (isPeakHour(userProfile, hour) && (task?.skip_count ?? 0) >= 3) {
    return {
      title,
      body: 'Your window is open. Good moment to take one small step.',
    };
  }

  if (hour >= 22) {
    return {
      title,
      body: 'Small next step before you wind down.',
    };
  }

  return {
    title,
    body: 'This is a good time to start before it becomes urgent.',
  };
}

async function scheduleEntityReminder({ entity, keyPrefix, date, title, body, data }) {
  const key = notificationKey(keyPrefix, entity);
  if (!key) {
    return reasonResult('missing_entity_id');
  }

  const trigger = triggerFromDate(date);
  if (!trigger) {
    return reasonResult('missing_time');
  }

  await cancelRegisteredNotification(key).catch(() => null);
  const result = await scheduleLocalNotification({
    title,
    body,
    trigger,
    data: {
      type: notificationTypeFromKey(key),
      reminder_key: key,
      ...data,
    },
  });

  if (result.ok) {
    await rememberScheduledNotification(key, result.id);
  }

  return result;
}

export async function scheduleRhythmReminder(rhythm = {}) {
  const preferences = await getReminderPreferences();
  if (!preferences.reminders_enabled || !preferences.rhythm_reminders_enabled) {
    return reasonResult('reminders_disabled');
  }

  const date = dateFromRhythmTiming(rhythm, preferences.preferred_work_time);
  if (!date) {
    return reasonResult('missing_time');
  }

  const rhythmId = rhythmIdForNotification(rhythm);
  const copy = buildRhythmNotificationContent(rhythm);
  return scheduleEntityReminder({
    entity: rhythm,
    keyPrefix: 'rhythm',
    date,
    title: copy.title,
    body: copy.body,
    data: {
      rhythm_id: rhythmId,
      itemId: rhythmId,
      itemType: 'rhythm',
      source: 'rhythm_reminder',
      itemSource: rhythm.source ?? rhythm.data?.source ?? null,
      title_snapshot: copy.title,
      route: '/(app)/rhythms',
    },
  });
}

export async function scheduleTaskReminder(task = {}) {
  const preferences = await getReminderPreferences();
  if (!preferences.reminders_enabled || !preferences.task_reminders_enabled) {
    return reasonResult('reminders_disabled');
  }

  const date = dateFromTaskTiming(task);
  if (!date) {
    return reasonResult('missing_time');
  }

  const taskId = taskIdForNotification(task);
  const copy = buildTaskNotificationContent(task);
  return scheduleEntityReminder({
    entity: task,
    keyPrefix: 'task',
    date,
    title: copy.title,
    body: copy.body,
    data: {
      task_id: taskId,
      itemId: taskId,
      itemType: 'task',
      source: 'due_task',
      itemSource: task.source ?? task.data?.source ?? null,
      title_snapshot: copy.title,
      route: '/(app)',
    },
  });
}

export async function scheduleDevTestReminder() {
  if (!__DEV__) {
    return reasonResult('dev_only');
  }

  const current = await getNotificationPermissionStatus();
  if (!current.ok || !current.granted) {
    const requested = await requestNotificationPermission();
    if (!requested.ok || !requested.granted) {
      return reasonResult('permission_denied');
    }
  }

  return scheduleLocalNotification({
    title: 'DROME reminder',
    body: 'Test reminder from DROME.',
    trigger: { seconds: 5 },
    data: { type: 'dev_test_reminder', route: '/(app)' },
  });
}

async function evaluateAndRequestNudge() {
  const network = await NetInfo.fetch();
  if (!network.isConnected) {
    return false;
  }

  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user?.id;
  if (!userId) {
    return false;
  }

  const [{ data: profile }, task] = await Promise.all([
    supabase.from('behavioral_profiles').select('*').eq('user_id', userId).maybeSingle(),
    getDueTask(userId).catch(() => null),
  ]);

  const userProfile = profile ?? null;
  if (!(await shouldSendNudge(userId, userProfile))) {
    return false;
  }

  const fallbackTask = task ?? (await getFallbackTask(userId).catch(() => null));
  const isPremium =
    userProfile?.subscription === 'premium' ||
    userProfile?.plan === 'premium' ||
    userProfile?.is_premium === true;
  const copy = generateNudgeCopy(fallbackTask, userProfile, isPremium);

  // TODO: Supabase Edge Function should look up push token and call Expo Push API server-side.
  const { error } = await supabase.functions.invoke('send-push-nudge', {
    body: {
      userId,
      taskId: fallbackTask?.id ?? null,
      title: copy.title,
      body: copy.body,
    },
  });

  if (error) {
    throw error;
  }

  await markNudgeSent(userId);
  trackNotificationSent(userId, fallbackTask?.id ?? null, new Date().getHours(), 'daily_check');
  return true;
}

export async function scheduleDailyCheck() {
  if (dailyCheckRegistered || shouldSkipBackgroundRegistration()) {
    return;
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');

    if (!dailyCheckTaskDefined) {
      TaskManager.defineTask(DAILY_CHECK_TASK, async () => {
        try {
          const didSend = await evaluateAndRequestNudge();
          return didSend
            ? BackgroundFetch.BackgroundFetchResult.NewData
            : BackgroundFetch.BackgroundFetchResult.NoData;
        } catch {
          return BackgroundFetch.BackgroundFetchResult.Failed;
        }
      });
      dailyCheckTaskDefined = true;
    }

    const status = await BackgroundFetch.getStatusAsync();
    if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
      return;
    }

    const registered = await TaskManager.isTaskRegisteredAsync(DAILY_CHECK_TASK);
    if (!registered) {
      await BackgroundFetch.registerTaskAsync(DAILY_CHECK_TASK, {
        minimumInterval: 60 * 15,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    }

    dailyCheckRegistered = true;
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] daily check registration skipped:', error?.message ?? error);
    }
  }
}

export function handleDeepLink(url, router) {
  if (!url || !router) {
    return false;
  }

  const parsed = Linking.parse(url);
  const path = parsed.path ?? '';
  const host = parsed.hostname ?? '';
  const route = host ? `${host}${path ? `/${path}` : ''}` : path;

  if (route.startsWith('task/')) {
    const taskId = route.split('/')[1];
    router.push({
      pathname: '/(app)',
      params: { focusTaskId: taskId },
    });
    return true;
  }

  if (route === 'reentry') {
    router.push('/reentry');
    return true;
  }

  if (route === 'premium') {
    router.push('/premium');
    return true;
  }

  return false;
}

export function initNotificationListeners(router) {
  void trackNotificationSession();
  void ensureReminderActionCategory();

  if (notificationResponseSubscription) {
    return () => {};
  }

  notificationResponseSubscription = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      const content = response.notification.request.content;
      const data = content.data ?? {};
      const taskId = data.taskId ?? data.task_id;
      const rhythmId = data.rhythmId ?? data.rhythm_id;
      const reminderType = data.type ?? data.reminder_type ?? null;
      const actionIdentifier = response.actionIdentifier ?? Notifications.DEFAULT_ACTION_IDENTIFIER;
      const actionName =
        actionIdentifier === DROME_NOTIFICATION_ACTIONS.start
          ? 'start'
          : actionIdentifier === DROME_NOTIFICATION_ACTIONS.later
            ? 'later'
            : actionIdentifier === DROME_NOTIFICATION_ACTIONS.open
              ? 'open'
              : actionIdentifier === 'expo.modules.notifications.actions.DISMISSED'
                ? 'dismissed'
                : 'default';

      trackEvent('drome_notification_opened', {
        reminder_type: reminderType ?? (taskId ? 'task_reminder' : 'unknown'),
        action: actionName,
      });

      if (actionIdentifier === DROME_NOTIFICATION_ACTIONS.later) {
        trackEvent('drome_notification_action_later', {
          reminder_type: reminderType ?? (taskId ? 'task_reminder' : 'unknown'),
        });
        const userId = data.userId ?? data.user_id;
        if (userId) {
          void trackBehavioralEvent('notification_tapped', {
            userId,
            task_id: taskId ?? null,
            rhythm_id: rhythmId ?? null,
            source: reminderType ?? 'notification',
            metadata: {
              reminder_type: reminderType ?? (taskId ? 'task_reminder' : 'unknown'),
              action: actionName,
            },
          });
        }
        // Later intentionally does not mutate or reschedule yet. Smart reminder cooldowns prevent loops.
        return;
      }

      if (actionIdentifier === DROME_NOTIFICATION_ACTIONS.open) {
        router.push('/(app)');
      } else if (reminderType === 'rhythm_reminder') {
        router.push('/(app)/rhythms');
      } else if (taskId || reminderType === 'task_reminder') {
        router.push({
          pathname: '/(app)',
          params: taskId ? { focusTaskId: String(taskId) } : {},
        });
      } else {
        const route = data.route ?? data.url ?? data.deepLink;
        if (typeof route === 'string') {
          const handled = handleDeepLink(route, router);
          if (!handled && route.startsWith('/')) {
            router.push(route);
          }
        } else {
          router.push('/(app)');
        }
      }

      const userId = data.userId ?? data.user_id;
      if (userId) {
        trackNotificationTapped(userId, taskId ?? null, data.hoursSinceSent ?? data.hours_since_sent);
        void trackBehavioralEvent('notification_tapped', {
          userId,
          task_id: taskId ?? null,
          rhythm_id: rhythmId ?? null,
          source: reminderType ?? 'notification',
          metadata: {
            reminder_type: reminderType ?? (taskId ? 'task_reminder' : 'unknown'),
            action: actionName,
          },
        });
      }
    },
  );

  return () => {
    notificationResponseSubscription?.remove();
    notificationResponseSubscription = null;
  };
}

export function registerNotificationHandlers(router) {
  return initNotificationListeners(router);
}
