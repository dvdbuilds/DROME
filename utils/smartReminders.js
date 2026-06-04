import AsyncStorage from '@react-native-async-storage/async-storage';

import { trackEvent } from './analytics';
import { analyzeTaskActionability, getActionabilityPrompt } from './actionability';
import { getBehavioralProfile, getBehavioralProfileSummary } from './behavioralProfile';
import {
  areRhythmRemindersEnabled,
  areTaskRemindersEnabled,
  buildRhythmNotificationContent,
  buildTaskNotificationContent,
  cancelNotification,
  getReminderPreferences,
  scheduleLocalNotification,
} from './notifications';
import { getRhythmUrgency, isRhythmDue } from './rhythmDue';
import { supabase } from './supabase';

const SMART_REMINDER_IDS_KEY = 'smart_reminder_ids';
const SMART_REMINDER_HISTORY_KEY = 'smart_reminder_history_v2';
const ITEM_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 45 * 60 * 1000;
const MAX_TASK_REMINDERS_PER_REFRESH = 3;
const MAX_RHYTHM_REMINDERS_PER_REFRESH = 2;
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
const ACTION_VERBS = [
  'add',
  'book',
  'buy',
  'call',
  'clean',
  'draft',
  'email',
  'finish',
  'open',
  'prepare',
  'read',
  'review',
  'send',
  'start',
  'study',
  'write',
];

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

function nextProfilePeakDate(summary = {}) {
  const peakHours = Array.isArray(summary.peak_hours)
    ? summary.peak_hours.map(Number).filter((hour) => Number.isFinite(hour) && hour >= 0 && hour <= 23)
    : [];
  if (peakHours.length === 0) return null;

  const now = Date.now();
  const candidates = peakHours
    .map((hour) => nextDateAt(hour, 0))
    .filter(Boolean)
    .sort((a, b) => a.getTime() - b.getTime());
  return candidates.find((date) => date.getTime() > now + 30 * 1000) ?? null;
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

async function readSmartReminderHistory() {
  try {
    const raw = await AsyncStorage.getItem(SMART_REMINDER_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeSmartReminderHistory(value) {
  await AsyncStorage.setItem(SMART_REMINDER_HISTORY_KEY, JSON.stringify(value ?? {}));
}

async function getReminderCooldownState(key) {
  if (!key) return { isCoolingDown: false };
  const history = await readSmartReminderHistory();
  const entry = history[key] ?? {};
  const lastScheduledAt = entry.lastScheduledAt ? new Date(entry.lastScheduledAt) : null;
  if (!lastScheduledAt || Number.isNaN(lastScheduledAt.getTime())) {
    return { isCoolingDown: false };
  }

  const ageMs = Date.now() - lastScheduledAt.getTime();
  const cooldownMs = entry.notificationId ? REFRESH_COOLDOWN_MS : ITEM_COOLDOWN_MS;
  return {
    isCoolingDown: ageMs >= 0 && ageMs < cooldownMs,
    remainingMs: Math.max(0, cooldownMs - ageMs),
    notificationId: entry.notificationId ?? null,
  };
}

async function rememberReminderScheduled(key, notificationId, date) {
  if (!key) return;
  const history = await readSmartReminderHistory();
  history[key] = {
    notificationId,
    lastScheduledAt: new Date().toISOString(),
    scheduledFor: date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
  };
  await writeSmartReminderHistory(history);
}

async function writeSmartReminderIds(value) {
  await AsyncStorage.setItem(SMART_REMINDER_IDS_KEY, JSON.stringify(value ?? {}));
}

async function replaceSmartReminderId(key, notificationId) {
  const ids = await readSmartReminderIds();
  ids[key] = notificationId;
  await writeSmartReminderIds(ids);
}

async function cancelExistingSmartReminder(key, options = {}) {
  if (!key) return { ok: false, cancelled: false };

  const ids = await readSmartReminderIds();
  const notificationId = ids[key];
  if (!notificationId) {
    return { ok: true, cancelled: false };
  }

  await cancelNotification(notificationId);
  delete ids[key];
  await writeSmartReminderIds(ids);
  const history = await readSmartReminderHistory();
  if (history[key]) {
    if (options.clearHistory === true) {
      delete history[key];
    } else {
      history[key] = {
        ...history[key],
        notificationId: null,
        cancelledAt: new Date().toISOString(),
      };
    }
    await writeSmartReminderHistory(history);
  }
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
  const peakDate = nextProfilePeakDate(profileSummary);
  if (peakDate) {
    return peakDate;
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
  if (isRhythmDue(rhythm)) {
    return new Date(Date.now() + 5 * 60 * 1000);
  }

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

function safeTitle(value, fallback = 'your next action') {
  const title = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return fallback;
  return title.length > 72 ? `${title.slice(0, 69).trim()}...` : title;
}

function hasClearNextAction(task = {}) {
  if (Array.isArray(task.micro_steps ?? task.data?.micro_steps) && (task.micro_steps ?? task.data?.micro_steps).length > 0) {
    return true;
  }
  if (Number(task.estimated_minutes ?? task.data?.estimated_minutes) > 0) {
    return true;
  }
  const title = String(task.title ?? task.data?.title ?? '').trim().toLowerCase();
  return ACTION_VERBS.some((verb) => title.startsWith(`${verb} `) || title === verb);
}

function isDueSoon(task = {}, now = new Date()) {
  const dueDate = task.due_date ?? task.data?.due_date ?? null;
  if (!dueDate) return false;
  const date = new Date(dueDate);
  if (Number.isNaN(date.getTime())) return false;
  return date.getTime() <= now.getTime() + 24 * 60 * 60 * 1000;
}

function hasPreferredReminderSignal(item = {}) {
  return Boolean(
    normalizePreferredTime(item.preferred_time ?? item.data?.preferred_time) ||
      item.due_date ||
      item.data?.due_date ||
      item.scheduled_time ||
      item.data?.scheduled_time ||
      item.frequency ||
      item.data?.frequency,
  );
}

function getTaskActionability(task = {}) {
  if (task.is_actionable === false || task.data?.is_actionable === false) {
    return {
      isActionable: false,
      reason: task.non_actionable_reason ?? task.data?.non_actionable_reason ?? 'too_vague',
      prompt: getActionabilityPrompt(task.non_actionable_reason ?? task.data?.non_actionable_reason),
    };
  }
  return analyzeTaskActionability(task.title ?? task.data?.title ?? '');
}

function buildTaskReminderCopy(task = {}, context = {}) {
  const title = safeTitle(task.title ?? task.data?.title);
  const actionability = context.actionability ?? getTaskActionability(task);
  if (!actionability.isActionable) {
    return {
      title,
      body: actionability.prompt ?? 'Make it a clear next step before adding pressure to it.',
    };
  }
  if (context.dueSoon) {
    return buildTaskNotificationContent(task);
  }
  if (hasClearNextAction(task)) {
    return {
      title,
      body: 'Good moment to move it forward.',
    };
  }
  if (context.profileWindow) {
    return {
      title,
      body: 'Good moment to start.',
    };
  }
  return {
    title,
    body: 'This is a good time to start before it becomes urgent.',
  };
}

function buildRhythmReminderCopy(rhythm = {}, context = {}) {
  return buildRhythmNotificationContent(rhythm, context);
}

export function scoreSmartTaskReminderCandidate(task = {}, options = {}) {
  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  const now = options.now instanceof Date ? options.now : new Date();
  const actionability = getTaskActionability(task);
  const date = getTaskReminderDate(task, profileSummary);
  const itemId = getItemId(task);
  if (!itemId || !date) {
    return { item: task, date, score: Number.NEGATIVE_INFINITY, reasons: ['not_schedulable'], actionability };
  }

  let score = 40;
  const reasons = [];
  const dueSoon = isDueSoon(task, now);
  const clearNextAction = hasClearNextAction(task);
  const skipCount = Math.max(0, Number(task.skip_count ?? task.data?.skip_count ?? 0) || 0);
  const categorySkipRate = Number(profileSummary.category_skip_rates?.[task.category ?? task.data?.category]);

  if (actionability.isActionable) {
    score += 24;
    reasons.push('actionable');
  } else {
    score -= 18;
    reasons.push('needs_clarification');
  }
  if (clearNextAction) {
    score += 14;
    reasons.push('clear_next_action');
  }
  if (dueSoon) {
    score += 24;
    reasons.push('due_soon');
  }
  if (normalizePreferredTime(task.preferred_time ?? task.data?.preferred_time)) {
    score += 10;
    reasons.push('preferred_time');
  }
  if (skipCount > 0) {
    score -= Math.min(14, skipCount * 3);
    reasons.push('recently_skipped');
  }
  if (Number.isFinite(categorySkipRate)) {
    if (categorySkipRate <= 0.25) score += 5;
    if (categorySkipRate >= 0.55) score -= 8;
  }

  return {
    item: task,
    date,
    score,
    reasons,
    actionability,
    dueSoon,
    profileWindow: Boolean(getProfileReminderHour(profileSummary) !== null || nextProfilePeakDate(profileSummary)),
  };
}

export function scoreSmartRhythmReminderCandidate(rhythm = {}, options = {}) {
  const profileSummary = options.profileSummary ?? getBehavioralProfileSummary(options.behavioralProfile);
  const date = getRhythmReminderDate(rhythm, profileSummary);
  const itemId = getItemId(rhythm);
  if (!itemId || !date) {
    return { item: rhythm, date, score: Number.NEGATIVE_INFINITY, reasons: ['not_schedulable'] };
  }

  const isDue = isRhythmDue(rhythm);
  const urgency = getRhythmUrgency(rhythm);
  const urgencyBoosts = { low: 4, medium: 12, high: 24, critical: 34 };
  let score = 48 + (urgencyBoosts[urgency] ?? 8);
  const reasons = [`urgency_${urgency}`];

  if (isDue) {
    score += 24;
    reasons.push('due_rhythm');
  }
  if (hasPreferredReminderSignal(rhythm)) {
    score += 8;
    reasons.push('timing_signal');
  }

  return { item: rhythm, date, score, reasons, isDue, urgency };
}

function selectTopCandidates(scored = [], limit = 1) {
  return scored
    .filter((candidate) => Number.isFinite(candidate.score))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(a.date ?? 0).getTime() - new Date(b.date ?? 0).getTime();
    })
    .slice(0, limit);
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
  const date = options.date ?? getTaskReminderDate(task, profileSummary);
  const cooldown = await getReminderCooldownState(key);
  if (cooldown.isCoolingDown && options.force !== true) {
    return safeReason('cooldown', {
      notificationId: cooldown.notificationId,
      remainingMs: cooldown.remainingMs,
    });
  }
  await cancelExistingSmartReminder(key);
  const copy = buildTaskReminderCopy(task, {
    actionability: options.actionability,
    dueSoon: options.dueSoon,
    profileWindow: options.profileWindow,
  });

  const result = await scheduleLocalNotification({
    title: copy.title,
    body: copy.body,
    trigger: { date },
    data: {
      type: 'task_reminder',
      task_id: itemId,
      itemId,
      itemType: 'task',
      source: 'smart_reminder',
      itemSource: task.source ?? task.data?.source ?? null,
      title_snapshot: copy.title,
      reminder_key: key,
      route: '/(app)',
    },
  });

  if (result.ok) {
    await replaceSmartReminderId(key, result.id);
    await rememberReminderScheduled(key, result.id, date);
    trackEvent('smart_task_reminder_scheduled', {
      type: 'task',
      preferred_time:
        normalizePreferredTime(task.preferred_time ?? task.data?.preferred_time) ??
        preferredTimeFromProfileSummary(profileSummary),
      scheduled_bucket: scheduledBucket(date),
      reminder_context: options.actionability?.isActionable === false ? 'clarify' : options.dueSoon ? 'due' : 'next_action',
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
  const date = options.date ?? getRhythmReminderDate(rhythm, profileSummary);
  const cooldown = await getReminderCooldownState(key);
  if (cooldown.isCoolingDown && options.force !== true) {
    return safeReason('cooldown', {
      notificationId: cooldown.notificationId,
      remainingMs: cooldown.remainingMs,
    });
  }
  await cancelExistingSmartReminder(key);
  const copy = buildRhythmReminderCopy(rhythm, {
    isDue: options.isDue,
    urgency: options.urgency,
  });

  const result = await scheduleLocalNotification({
    title: copy.title,
    body: copy.body,
    trigger: { date },
    data: {
      type: 'rhythm_reminder',
      rhythm_id: itemId,
      itemId,
      itemType: 'rhythm',
      source: 'smart_reminder',
      itemSource: rhythm.source ?? rhythm.data?.source ?? null,
      title_snapshot: copy.title,
      reminder_key: key,
      route: '/(app)/rhythms',
    },
  });

  if (result.ok) {
    await replaceSmartReminderId(key, result.id);
    await rememberReminderScheduled(key, result.id, date);
    trackEvent('smart_rhythm_reminder_scheduled', {
      type: 'rhythm',
      preferred_time:
        normalizePreferredTime(rhythm.preferred_time ?? rhythm.data?.preferred_time) ??
        preferredTimeFromProfileSummary(profileSummary),
      scheduled_bucket: scheduledBucket(date),
      urgency: options.urgency ?? getRhythmUrgency(rhythm),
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
  const taskCandidates = selectTopCandidates(
    tasks.map((task) => scoreSmartTaskReminderCandidate(task, { profileSummary })),
    MAX_TASK_REMINDERS_PER_REFRESH,
  );
  const rhythmCandidates = selectTopCandidates(
    rhythms.map((rhythm) => scoreSmartRhythmReminderCandidate(rhythm, { profileSummary })),
    MAX_RHYTHM_REMINDERS_PER_REFRESH,
  );

  for (const candidate of taskCandidates) {
    taskResults.push(
      await scheduleSmartTaskReminder(candidate.item, {
        profileSummary,
        date: candidate.date,
        actionability: candidate.actionability,
        dueSoon: candidate.dueSoon,
        profileWindow: candidate.profileWindow,
      }),
    );
  }

  for (const candidate of rhythmCandidates) {
    rhythmResults.push(
      await scheduleSmartRhythmReminder(candidate.item, {
        profileSummary,
        date: candidate.date,
        isDue: candidate.isDue,
        urgency: candidate.urgency,
      }),
    );
  }

  const taskScheduled = taskResults.filter((result) => result.ok).length;
  const rhythmScheduled = rhythmResults.filter((result) => result.ok).length;
  const cooldownCount = [...taskResults, ...rhythmResults].filter((result) => result.reason === 'cooldown').length;
  trackEvent('smart_reminders_refreshed', {
    type: 'manual',
    task_count: taskScheduled,
    rhythm_count: rhythmScheduled,
    task_candidate_count: taskCandidates.length,
    rhythm_candidate_count: rhythmCandidates.length,
    cooldown_count: cooldownCount,
  });

  return {
    ok: true,
    taskScheduled,
    rhythmScheduled,
    taskCandidates: taskCandidates.length,
    rhythmCandidates: rhythmCandidates.length,
    cooldownCount,
    taskSkipped: Math.max(0, tasks.length - taskScheduled),
    rhythmSkipped: Math.max(0, rhythms.length - rhythmScheduled),
  };
}

export async function cancelSmartReminderForItem(itemId, options = {}) {
  if (!itemId) {
    return safeReason('missing_item_id');
  }

  const keys = [reminderKey('task', itemId), reminderKey('rhythm', itemId)].filter(Boolean);
  const results = [];
  for (const key of keys) {
    results.push(await cancelExistingSmartReminder(key, options));
  }

  return {
    ok: true,
    cancelledCount: results.filter((result) => result.cancelled).length,
  };
}
