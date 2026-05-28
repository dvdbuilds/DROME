import AsyncStorage from '@react-native-async-storage/async-storage';

import { trackEvent } from './analytics';
import { getBehavioralProfile, getBehavioralProfileSummary } from './behavioralProfile';
import {
  areRhythmRemindersEnabled,
  areTaskRemindersEnabled,
  cancelNotification,
  getReminderPreferences,
  scheduleLocalNotification,
} from './notifications';
import { supabase } from './supabase';

const SMART_REMINDER_IDS_KEY = 'smart_reminder_ids';
const PREFERRED_TIME_HOURS = {
  morning: 9,
  afternoon: 14,
  evening: 18,
  night: 21,
};
const ACTIVE_TASK_STATUSES = new Set(['active', 'todo', 'pending', 'open']);
const BLOCKED_TASK_STATUSES = new Set(['completed', 'complete', 'done', 'archived', 'deleted']);
const ACTIVE_RHYTHM_STATUSES = new Set(['active', 'joined', 'pending', 'open']);
const BLOCKED_RHYTHM_STATUSES = new Set(['archived', 'deleted', 'inactive', 'completed', 'complete']);

function safeReason(reason, extra = {}) {
  return { ok: false, reason, ...extra };
}

function normalizePreferredTime(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return PREFERRED_TIME_HOURS[normalized] ? normalized : null;
}

function preferredTimeFromProfileSummary(summary = {}) {
  return normalizePreferredTime(summary.strongest_time_bucket);
}

function getProfileReminderHour(summary = {}) {
  const hour = Number(summary.best_notification_hour);
  return Number.isFinite(hour) && hour >= 0 && hour <= 23 ? Math.round(hour) : null;
}

async function resolveBehavioralProfileSummary(explicitProfile = null) {
  if (explicitProfile) return getBehavioralProfileSummary(explicitProfile);
  try {
    const { data } = await supabase.auth.getUser();
    const profile = data?.user?.id ? await getBehavioralProfile(data.user.id) : null;
    return getBehavioralProfileSummary(profile);
  } catch {
    return getBehavioralProfileSummary(null);
  }
}

function parseClockTime(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function nextDateAt(hour, minute = 0, baseDate = null) {
  const date = baseDate ? new Date(baseDate) : new Date();
  if (Number.isNaN(date.getTime())) return null;

  date.setHours(hour, minute, 0, 0);
  if (!baseDate && date.getTime() <= Date.now() + 30 * 1000) {
    date.setDate(date.getDate() + 1);
  }
  return date.getTime() > Date.now() + 30 * 1000 ? date : null;
}

function reminderKey(type, itemId) {
  return itemId ? `${type}:${itemId}` : null;
}

function getItemId(item = {}) {
  return item.id ?? item.remote_id ?? item.local_id ?? item.data?.id ?? item.data?.local_id ?? null;
}

function getStatus(item = {}) {
  return String(item.status ?? item.data?.status ?? '').trim().toLowerCase();
}

function hasDeletedMarker(item = {}) {
  return Boolean(
    item.deleted_at ??
      item.archived_at ??
      item.data?.deleted_at ??
      item.data?.archived_at,
  );
}

function scheduledBucket(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return 'unknown';
  const hour = date.getHours();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  if (hour < 21) return 'evening';
  return 'night';
}

async function readSmartReminderIds() {
  try {
    const raw = await AsyncStorage.getItem(SMART_REMINDER_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeSmartReminderIds(value) {
  await AsyncStorage.setItem(SMART_REMINDER_IDS_KEY, JSON.stringify(value ?? {}));
}

async function replaceSmartReminderId(key, notificationId) {
  const ids = await readSmartReminderIds();
  ids[key] = notificationId;
  await writeSmartReminderIds(ids);
}

async function cancelExistingSmartReminder(key) {
  if (!key) return { ok: false, cancelled: false };

  const ids = await readSmartReminderIds();
  const notificationId = ids[key];
  if (!notificationId) {
    return { ok: true, cancelled: false };
  }

  await cancelNotification(notificationId);
  delete ids[key];
  await writeSmartReminderIds(ids);
  trackEvent('smart_reminder_cancelled', {
    type: key.startsWith('task:') ? 'task' : 'rhythm',
  });
  return { ok: true, cancelled: true };
}

export async function getPreferredReminderWindow() {
  const preferences = await getReminderPreferences();
  return normalizePreferredTime(preferences.preferred_work_time) ?? 'evening';
}

export function getReminderTimeForPreferredPeriod(preferredTime) {
  const normalized = normalizePreferredTime(preferredTime) ?? 'evening';
  return nextDateAt(PREFERRED_TIME_HOURS[normalized], 0);
}

function getReminderTimeFromProfileOrPreference(profileSummary = {}, preferredTime = null, fallback = 'evening') {
  const bestHour = getProfileReminderHour(profileSummary);
  if (bestHour !== null) {
    return nextDateAt(bestHour, 0);
  }
  return getReminderTimeForPreferredPeriod(
    normalizePreferredTime(preferredTime) ?? preferredTimeFromProfileSummary(profileSummary) ?? fallback,
  );
}

function getTaskReminderDate(task = {}, profileSummary = {}) {
  const dueDate = task.due_date ?? task.data?.due_date ?? null;
  const dueTime = parseClockTime(task.due_time ?? task.data?.due_time);
  const preferredTime = normalizePreferredTime(task.preferred_time ?? task.data?.preferred_time);

  if (dueDate && dueTime) {
    return nextDateAt(dueTime.hour, dueTime.minute, dueDate);
  }

  if (dueDate) {
    const hour = getProfileReminderHour(profileSummary) ?? PREFERRED_TIME_HOURS[preferredTime ?? 'morning'];
    return nextDateAt(hour, 0, dueDate);
  }

  if (preferredTime) {
    return getReminderTimeFromProfileOrPreference(profileSummary, preferredTime);
  }

  return null;
}

function getRhythmReminderDate(rhythm = {}, profileSummary = {}) {
  const scheduledTime = parseClockTime(rhythm.scheduled_time ?? rhythm.data?.scheduled_time);
  if (scheduledTime) {
    return nextDateAt(scheduledTime.hour, scheduledTime.minute);
  }

  const preferredTime = normalizePreferredTime(rhythm.preferred_time ?? rhythm.data?.preferred_time);
  if (preferredTime) {
    return getReminderTimeFromProfileOrPreference(profileSummary, preferredTime);
  }

  const hasRecurrence =
    Boolean(rhythm.frequency ?? rhythm.data?.frequency) ||
    Boolean(rhythm.target_frequency_count ?? rhythm.data?.target_frequency_count) ||
    Boolean(rhythm.target_frequency_unit ?? rhythm.data?.target_frequency_unit);
  return hasRecurrence ? getReminderTimeFromProfileOrPreference(profileSummary, null, 'evening') : null;
}

export async function shouldScheduleReminderForTask(task = {}, options = {}) {
  if (!(await areTaskRemindersEnabled())) {
    return false;
  }

  const status = getStatus(task);
  if (hasDeletedMarker(task) || BLOCKED_TASK_STATUSES.has(status)) {
    return false;
  }

  if (status && !ACTIVE_TASK_STATUSES.has(status)) {
    return false;
  }

  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  return Boolean(getItemId(task) && getTaskReminderDate(task, profileSummary));
}

export async function shouldScheduleReminderForRhythm(rhythm = {}, options = {}) {
  if (!(await areRhythmRemindersEnabled())) {
    return false;
  }

  const status = getStatus(rhythm);
  if (hasDeletedMarker(rhythm) || BLOCKED_RHYTHM_STATUSES.has(status)) {
    return false;
  }

  if (status && !ACTIVE_RHYTHM_STATUSES.has(status)) {
    return false;
  }

  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  return Boolean(getItemId(rhythm) && getRhythmReminderDate(rhythm, profileSummary));
}

export async function scheduleSmartTaskReminder(task = {}, options = {}) {
  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  if (!(await shouldScheduleReminderForTask(task, { profileSummary }))) {
    return safeReason('not_eligible');
  }

  const itemId = getItemId(task);
  const key = reminderKey('task', itemId);
  const date = getTaskReminderDate(task, profileSummary);
  await cancelExistingSmartReminder(key);

  const result = await scheduleLocalNotification({
    title: 'Good time to handle this?',
    body: 'Open DROME and take the smallest next step.',
    trigger: { date },
    data: {
      type: 'task_reminder',
      task_id: itemId,
      reminder_key: key,
      route: '/(app)',
    },
  });

  if (result.ok) {
    await replaceSmartReminderId(key, result.id);
    trackEvent('smart_task_reminder_scheduled', {
      type: 'task',
      preferred_time:
        normalizePreferredTime(task.preferred_time ?? task.data?.preferred_time) ??
        preferredTimeFromProfileSummary(profileSummary),
      scheduled_bucket: scheduledBucket(date),
    });
    trackEvent('behavioral_profile_used_for_reminder', {
      has_enough_data: profileSummary.has_enough_data,
      strongest_time_bucket: profileSummary.strongest_time_bucket,
      has_best_notification_hour: profileSummary.best_notification_hour != null,
    });
  }

  return result;
}

export async function scheduleSmartRhythmReminder(rhythm = {}, options = {}) {
  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  if (!(await shouldScheduleReminderForRhythm(rhythm, { profileSummary }))) {
    return safeReason('not_eligible');
  }

  const itemId = getItemId(rhythm);
  const key = reminderKey('rhythm', itemId);
  const date = getRhythmReminderDate(rhythm, profileSummary);
  await cancelExistingSmartReminder(key);

  const result = await scheduleLocalNotification({
    title: 'Rhythm check-in',
    body: 'Good time to keep your rhythm?',
    trigger: { date },
    data: {
      type: 'rhythm_reminder',
      rhythm_id: itemId,
      reminder_key: key,
      route: '/(app)/rhythms',
    },
  });

  if (result.ok) {
    await replaceSmartReminderId(key, result.id);
    trackEvent('smart_rhythm_reminder_scheduled', {
      type: 'rhythm',
      preferred_time:
        normalizePreferredTime(rhythm.preferred_time ?? rhythm.data?.preferred_time) ??
        preferredTimeFromProfileSummary(profileSummary),
      scheduled_bucket: scheduledBucket(date),
    });
    trackEvent('behavioral_profile_used_for_reminder', {
      has_enough_data: profileSummary.has_enough_data,
      strongest_time_bucket: profileSummary.strongest_time_bucket,
      has_best_notification_hour: profileSummary.best_notification_hour != null,
    });
  }

  return result;
}

export async function refreshSmartReminders({ tasks = [], rhythms = [], behavioralProfile = null } = {}) {
  const taskResults = [];
  const rhythmResults = [];
  const profileSummary = await resolveBehavioralProfileSummary(behavioralProfile);

  for (const task of tasks) {
    taskResults.push(await scheduleSmartTaskReminder(task, { profileSummary }));
  }

  for (const rhythm of rhythms) {
    rhythmResults.push(await scheduleSmartRhythmReminder(rhythm, { profileSummary }));
  }

  const taskScheduled = taskResults.filter((result) => result.ok).length;
  const rhythmScheduled = rhythmResults.filter((result) => result.ok).length;
  trackEvent('smart_reminders_refreshed', {
    type: 'manual',
    task_count: taskScheduled,
    rhythm_count: rhythmScheduled,
  });

  return {
    ok: true,
    taskScheduled,
    rhythmScheduled,
    taskSkipped: taskResults.length - taskScheduled,
    rhythmSkipped: rhythmResults.length - rhythmScheduled,
  };
}

export async function cancelSmartReminderForItem(itemId) {
  if (!itemId) {
    return safeReason('missing_item_id');
  }

  const keys = [reminderKey('task', itemId), reminderKey('rhythm', itemId)].filter(Boolean);
  const results = [];
  for (const key of keys) {
    results.push(await cancelExistingSmartReminder(key));
  }

  return {
    ok: true,
    cancelledCount: results.filter((result) => result.cancelled).length,
  };
}
