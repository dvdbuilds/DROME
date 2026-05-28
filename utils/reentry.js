import AsyncStorage from '@react-native-async-storage/async-storage';

import { trackEvent } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';
import { resetMomentumForReentry, normalizeDifficultyLevel, selectNextExecutableTask } from './executionEngine';
import { getActiveQueue } from './taskManager';
import { supabase } from './supabase';

const LAST_ACTIVE_PREFIX = 'drome_last_active_at';
const REENTRY_SEEN_PREFIX = 'drome_reentry_seen';
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

function storageKey(prefix, userId = 'device') {
  return `${prefix}:${userId || 'device'}`;
}

function toIsoDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function parseTime(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

async function getCurrentUserId() {
  try {
    const { data } = await supabase.auth.getUser();
    return data?.user?.id ?? null;
  } catch {
    return null;
  }
}

async function getCloudLastActiveAt(userId) {
  if (!userId) return null;
  try {
    const { data, error } = await supabase
      .from('users')
      .select('last_active_at')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw error;
    return data?.last_active_at ?? null;
  } catch (error) {
    if (__DEV__) {
      console.warn('[reentry] cloud last active skipped:', error?.message ?? error);
    }
    return null;
  }
}

async function updateCloudLastActiveAt(userId, lastActiveAt) {
  if (!userId) return;
  try {
    await supabase
      .from('users')
      .update({ last_active_at: lastActiveAt })
      .eq('id', userId);
  } catch (error) {
    if (__DEV__) {
      console.warn('[reentry] cloud last active update skipped:', error?.message ?? error);
    }
  }
}

async function saveMostRecentLocalLastActive(userId, candidate) {
  const key = storageKey(LAST_ACTIVE_PREFIX, userId);
  const existing = await AsyncStorage.getItem(key);
  const existingTime = parseTime(existing);
  const candidateTime = parseTime(candidate);
  if (!candidateTime || (existingTime && existingTime > candidateTime)) {
    return existing;
  }
  await AsyncStorage.setItem(key, candidate);
  return candidate;
}

export async function ensureUserActivityRow(user) {
  const userId = typeof user === 'string' ? user : user?.id;
  if (!userId) {
    return null;
  }

  const now = new Date().toISOString();
  const { data: existing, error: selectError } = await supabase
    .from('users')
    .select('id, email, last_active_at')
    .eq('id', userId)
    .maybeSingle();

  if (selectError) {
    throw selectError;
  }

  if (!existing) {
    const { data, error } = await supabase
      .from('users')
      .insert({
        id: userId,
        email: typeof user === 'string' ? null : user?.email ?? null,
        last_active_at: now,
      })
      .select('*')
      .maybeSingle();

    if (error) {
      throw error;
    }
    await saveMostRecentLocalLastActive(userId, data?.last_active_at ?? now);
    return data;
  }

  if (!existing.last_active_at) {
    const { data, error } = await supabase
      .from('users')
      .update({ last_active_at: now })
      .eq('id', userId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw error;
    }
    await saveMostRecentLocalLastActive(userId, data?.last_active_at ?? now);
    return data;
  }

  await saveMostRecentLocalLastActive(userId, existing.last_active_at);
  return existing;
}

export async function getLastActiveAt(userId = null) {
  const resolvedUserId = userId ?? (await getCurrentUserId());
  const local = await AsyncStorage.getItem(storageKey(LAST_ACTIVE_PREFIX, resolvedUserId));
  if (local) {
    return local;
  }

  const cloud = await getCloudLastActiveAt(resolvedUserId);
  if (cloud) {
    await AsyncStorage.setItem(storageKey(LAST_ACTIVE_PREFIX, resolvedUserId), cloud);
  }
  return cloud;
}

export async function setLastActiveAt(date = new Date(), userId = null) {
  const resolvedUserId = userId ?? (await getCurrentUserId());
  const lastActiveAt = toIsoDate(date);
  await AsyncStorage.setItem(storageKey(LAST_ACTIVE_PREFIX, resolvedUserId), lastActiveAt);
  void updateCloudLastActiveAt(resolvedUserId, lastActiveAt);
  return { ok: true, lastActiveAt };
}

export async function updateLastActiveAt(userId = null) {
  return setLastActiveAt(new Date(), userId);
}

export function getHoursSinceLastActive(lastActiveAt, now = new Date()) {
  const lastActiveTime = parseTime(lastActiveAt);
  if (!lastActiveTime) return 0;
  return Math.max(0, (new Date(now).getTime() - lastActiveTime) / (1000 * 60 * 60));
}

export function getTimeAwayBucket(lastActiveAt, now = new Date()) {
  const lastActiveTime = parseTime(lastActiveAt);
  if (!lastActiveTime) return 'under_30_min';

  const awayMs = Math.max(0, new Date(now).getTime() - lastActiveTime);
  if (awayMs < THIRTY_MINUTES_MS) return 'under_30_min';
  if (awayMs < FOUR_HOURS_MS) return 'thirty_min_to_4_hours';
  if (awayMs < FORTY_EIGHT_HOURS_MS) return 'four_to_48_hours';
  return 'over_48_hours';
}

export function getReentryCopy(bucket) {
  switch (bucket) {
    case 'thirty_min_to_4_hours':
      return {
        title: 'Start small instead?',
        body: 'No need to force the whole thing. Take the smallest next step.',
        windowCopy: 'Your window is still open.',
      };
    case 'four_to_48_hours':
      return {
        title: 'Your window is still open.',
        body: 'Start with one small thing.',
        windowCopy: 'Your window is still open.',
      };
    case 'over_48_hours':
      return {
        title: "You're back.",
        body: 'No catch-up needed. Just one thing.',
        windowCopy: 'Clean slate.',
      };
    case 'under_30_min':
    default:
      return {
        title: 'Continue where you left off?',
        body: "You were already moving. Pick it back up when you're ready.",
        windowCopy: 'Your window is still open.',
      };
  }
}

function isInactiveTask(task = {}) {
  const status = String(task.status ?? '').trim().toLowerCase();
  return (
    Boolean(task.deleted_at || task.archived_at) ||
    ['completed', 'complete', 'done', 'archived', 'deleted'].includes(status) ||
    task.is_actionable === false
  );
}

function isDueToday(task = {}, now = new Date()) {
  const due = parseTime(task.due_date);
  if (!due) return false;
  const dueDate = new Date(due);
  const today = new Date(now);
  return (
    dueDate.getFullYear() === today.getFullYear() &&
    dueDate.getMonth() === today.getMonth() &&
    dueDate.getDate() === today.getDate()
  );
}

export function getSmallReentryTask(tasks = []) {
  if (!Array.isArray(tasks)) return null;

  const candidates = tasks.filter((task) => !isInactiveTask(task));
  if (candidates.length === 0) return null;

  const small = [...candidates].sort((a, b) => {
    const aLevel = normalizeDifficultyLevel(a);
    const bLevel = normalizeDifficultyLevel(b);
    const aMinutes = Number(a.estimated_minutes ?? 999);
    const bMinutes = Number(b.estimated_minutes ?? 999);
    const aSmall = aLevel <= 2 || aMinutes <= 10 ? 1 : 0;
    const bSmall = bLevel <= 2 || bMinutes <= 10 ? 1 : 0;
    if (bSmall !== aSmall) return bSmall - aSmall;
    const dueDelta = Number(isDueToday(b)) - Number(isDueToday(a));
    if (dueDelta !== 0) return dueDelta;
    if (aLevel !== bLevel) return aLevel - bLevel;
    return aMinutes - bMinutes;
  })[0];

  return small ?? selectNextExecutableTask(candidates, {}) ?? null;
}

async function getSeenState(userId) {
  try {
    const raw = await AsyncStorage.getItem(storageKey(REENTRY_SEEN_PREFIX, userId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function shouldShowReentry(userId) {
  const lastActiveAt = await getLastActiveAt(userId);
  if (!lastActiveAt) return false;

  const bucket = getTimeAwayBucket(lastActiveAt);
  if (bucket === 'under_30_min') return false;

  const seen = await getSeenState(userId);
  const seenAt = parseTime(seen?.seenAt);
  const lastActiveTime = parseTime(lastActiveAt);
  if (seenAt && lastActiveTime && seenAt >= lastActiveTime) {
    return false;
  }

  return true;
}

export async function getReentryState(userId = null) {
  const resolvedUserId = userId ?? (await getCurrentUserId());
  const lastActiveAt = await getLastActiveAt(resolvedUserId);
  const bucket = getTimeAwayBucket(lastActiveAt);
  const hoursAway = getHoursSinceLastActive(lastActiveAt);
  const copy = getReentryCopy(bucket);
  return {
    userId: resolvedUserId,
    lastActiveAt,
    bucket,
    hoursAway,
    ...copy,
  };
}

export async function markReentrySeen(userId = null) {
  const resolvedUserId = userId ?? (await getCurrentUserId());
  const state = await getReentryState(resolvedUserId);
  await AsyncStorage.setItem(
    storageKey(REENTRY_SEEN_PREFIX, resolvedUserId),
    JSON.stringify({
      seenAt: new Date().toISOString(),
      lastActiveAt: state.lastActiveAt,
      bucket: state.bucket,
    }),
  );
  return state;
}

export async function getLowestDifficultyTask(userId) {
  if (!userId) return null;
  const queue = await getActiveQueue(userId);
  return getSmallReentryTask(queue);
}

export async function handleReentryMomentumIfNeeded(bucket) {
  if (bucket !== 'over_48_hours') return null;
  return resetMomentumForReentry();
}

export function timeAwayHoursBucket(hoursAway = 0) {
  if (hoursAway < 0.5) return 'under_30_min';
  if (hoursAway < 4) return '0_4';
  if (hoursAway < 24) return '4_24';
  if (hoursAway < 48) return '24_48';
  return '48_plus';
}

export function trackReentryEvent(eventName, state, extra = {}) {
  trackEvent(eventName, {
    bucket: state?.bucket,
    has_suggested_task: Boolean(extra.hasSuggestedTask),
    time_away_hours_bucket: timeAwayHoursBucket(state?.hoursAway),
  });
  if (eventName === 'reentry_viewed' || eventName === 'reentry_start_small_tapped') {
    void trackBehavioralEvent(eventName, {
      source: 'reentry',
      metadata: {
        bucket: state?.bucket,
        has_suggested_task: Boolean(extra.hasSuggestedTask),
        time_away_hours_bucket: timeAwayHoursBucket(state?.hoursAway),
      },
    });
  }
}
