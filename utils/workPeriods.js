import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { updateGlobalProgressAfterActivity } from './globalProgress';
import { setLastActiveAt } from './reentry';
import { supabase } from './supabase';

export const WORK_PERIOD_GAP_MINUTES = 30;

const CURRENT_PREFIX = 'drome_current_work_period';
const RECENT_PREFIX = 'drome_recent_work_periods';
const QUEUE_PREFIX = 'drome_work_period_sync_queue';
const APP_OPEN_COOLDOWN_MS = 5 * 60 * 1000;
const COUNTER_BY_EVENT = {
  task_started: 'task_started_count',
  task_completed: 'task_completed_count',
  task_skipped: 'task_skipped_count',
  breakdown_opened: 'breakdown_count',
  breakdown_variant_requested: 'breakdown_count',
  brain_dump_processed: 'brain_dump_count',
  rhythm_completed: 'rhythm_completed_count',
};

let lastAppOpenedTrackedAt = 0;

function storageKey(prefix, userId) {
  return `${prefix}_${userId}`;
}

function createId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function minutesBetween(start, end) {
  const startTime = new Date(start).getTime();
  const endTime = new Date(end).getTime();
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return 0;
  return Math.max(0, Math.round((endTime - startTime) / 60000));
}

function activityHour(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? new Date().getHours() : date.getHours();
}

function activityDay(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? new Date().getDay() : date.getDay();
}

function durationBucket(minutes) {
  const value = Number(minutes) || 0;
  if (value < 5) return 'under_5m';
  if (value < 15) return '5_14m';
  if (value < 30) return '15_29m';
  if (value < 60) return '30_59m';
  if (value < 120) return '60_119m';
  return '120m_plus';
}

function periodStartBucket(period, nowIso) {
  return durationBucket(minutesBetween(period.started_at, nowIso));
}

async function getCurrentUserId() {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? null;
}

async function readJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    if (__DEV__) {
      console.warn('[work-period] storage read failed', error?.message ?? error);
    }
    return fallback;
  }
}

async function writeJson(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

function normalizeWorkPeriod(period = {}) {
  const now = new Date().toISOString();
  return {
    id: period.id ?? createId(),
    user_id: period.user_id,
    started_at: period.started_at ?? now,
    last_activity_at: period.last_activity_at ?? period.started_at ?? now,
    ended_at: period.ended_at ?? null,
    duration_minutes: period.duration_minutes ?? null,
    task_started_count: Number(period.task_started_count ?? 0),
    task_completed_count: Number(period.task_completed_count ?? 0),
    task_skipped_count: Number(period.task_skipped_count ?? 0),
    breakdown_count: Number(period.breakdown_count ?? 0),
    brain_dump_count: Number(period.brain_dump_count ?? 0),
    rhythm_completed_count: Number(period.rhythm_completed_count ?? 0),
    momentum_start: period.momentum_start ?? null,
    momentum_peak: period.momentum_peak ?? period.momentum_start ?? null,
    momentum_end: period.momentum_end ?? null,
    source: period.source ?? 'auto',
    created_at: period.created_at ?? now,
    updated_at: period.updated_at ?? now,
  };
}

function applyActivity(period, eventType, metadata = {}, nowIso = new Date().toISOString()) {
  const next = normalizeWorkPeriod({
    ...period,
    last_activity_at: nowIso,
    updated_at: nowIso,
  });
  const counter = COUNTER_BY_EVENT[eventType];
  if (counter) {
    next[counter] = Number(next[counter] ?? 0) + 1;
  }
  if (typeof metadata.momentum === 'number') {
    next.momentum_start = next.momentum_start ?? metadata.momentum;
    next.momentum_peak = Math.max(Number(next.momentum_peak ?? metadata.momentum), metadata.momentum);
    next.momentum_end = metadata.momentum;
  }
  return next;
}

function closePeriod(period, endedAt = period?.last_activity_at) {
  if (!period) return null;
  const ended = endedAt ?? period.last_activity_at ?? new Date().toISOString();
  return normalizeWorkPeriod({
    ...period,
    ended_at: ended,
    duration_minutes: minutesBetween(period.started_at, ended),
    updated_at: new Date().toISOString(),
  });
}

async function getQueue(userId) {
  return readJson(storageKey(QUEUE_PREFIX, userId), []);
}

async function writeQueue(userId, queue) {
  await writeJson(storageKey(QUEUE_PREFIX, userId), queue);
}

async function queueWorkPeriod(workPeriod) {
  if (!workPeriod?.user_id) return;
  const queue = await getQueue(workPeriod.user_id);
  const next = [
    ...queue.filter((item) => item.id !== workPeriod.id),
    { ...workPeriod, queued_at: new Date().toISOString() },
  ].slice(-50);
  await writeQueue(workPeriod.user_id, next);
}

async function saveCurrent(period) {
  await writeJson(storageKey(CURRENT_PREFIX, period.user_id), period);
}

async function addRecent(period) {
  if (!period?.user_id) return;
  const key = storageKey(RECENT_PREFIX, period.user_id);
  const recent = await readJson(key, []);
  const next = [period, ...recent.filter((item) => item.id !== period.id)].slice(0, 20);
  await writeJson(key, next);
}

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

function remotePayload(period) {
  return {
    id: period.id,
    user_id: period.user_id,
    started_at: period.started_at,
    last_activity_at: period.last_activity_at,
    ended_at: period.ended_at,
    duration_minutes: period.duration_minutes,
    task_started_count: period.task_started_count,
    task_completed_count: period.task_completed_count,
    task_skipped_count: period.task_skipped_count,
    breakdown_count: period.breakdown_count,
    brain_dump_count: period.brain_dump_count,
    rhythm_completed_count: period.rhythm_completed_count,
    momentum_start: period.momentum_start,
    momentum_peak: period.momentum_peak,
    momentum_end: period.momentum_end,
    source: period.source ?? 'auto',
    created_at: period.created_at,
    updated_at: period.updated_at,
  };
}

export async function syncWorkPeriodToSupabase(workPeriod) {
  if (!workPeriod?.user_id) return { ok: false };
  if (!(await isOnline())) {
    await queueWorkPeriod(workPeriod);
    return { ok: false, queued: true };
  }

  try {
    const { error } = await supabase
      .from('work_periods')
      .upsert(remotePayload(workPeriod), { onConflict: 'id' });
    if (error) throw error;
    if (__DEV__) {
      if (__DEV__) console.log('[work-period] sync success');
    }
    return { ok: true };
  } catch (error) {
    await queueWorkPeriod(workPeriod);
    if (__DEV__) {
      console.warn('[work-period] sync error', {
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
    }
    return { ok: false, queued: true };
  }
}

export async function syncQueuedWorkPeriods(userId) {
  if (!userId || !(await isOnline())) return { ok: true, synced: 0 };
  const queue = await getQueue(userId);
  const remaining = [];
  let synced = 0;

  for (const period of queue) {
    try {
      const { error } = await supabase
        .from('work_periods')
        .upsert(remotePayload(period), { onConflict: 'id' });
      if (error) throw error;
      synced += 1;
    } catch (error) {
      remaining.push(period);
      if (__DEV__) {
        console.warn('[work-period] sync error', {
          code: error?.code ?? null,
          message: error?.message ?? String(error),
        });
      }
    }
  }

  await writeQueue(userId, remaining);
  return { ok: remaining.length === 0, synced };
}

export async function getCurrentWorkPeriod() {
  const userId = await getCurrentUserId();
  if (!userId) return null;
  const current = await readJson(storageKey(CURRENT_PREFIX, userId), null);
  return current?.ended_at ? null : current;
}

export async function getActiveWorkPeriodId() {
  const current = await getCurrentWorkPeriod();
  return current?.id ?? null;
}

export async function startNewWorkPeriod(activityTime = new Date().toISOString(), metadata = {}) {
  const userId = metadata.userId ?? (await getCurrentUserId());
  if (!userId) return null;

  const period = normalizeWorkPeriod({
    user_id: userId,
    started_at: activityTime,
    last_activity_at: activityTime,
    momentum_start: metadata.momentum ?? null,
    momentum_peak: metadata.momentum ?? null,
    source: 'auto',
  });
  await saveCurrent(period);
  void syncWorkPeriodToSupabase(period);
  trackEvent('work_period_started', {
    start_hour: activityHour(activityTime),
    day_of_week: activityDay(activityTime),
    source: 'auto',
  });
  if (__DEV__) {
    if (__DEV__) console.log('[work-period] started new period');
  }
  return period;
}

export async function closeStaleWorkPeriodIfNeeded(now = new Date()) {
  const userId = await getCurrentUserId();
  if (!userId) return null;
  const current = await readJson(storageKey(CURRENT_PREFIX, userId), null);
  if (!current?.last_activity_at || current.ended_at) return current;

  const nowIso = now instanceof Date ? now.toISOString() : String(now);
  const gap = minutesBetween(current.last_activity_at, nowIso);
  if (gap <= WORK_PERIOD_GAP_MINUTES) return current;

  const closed = closePeriod(current, current.last_activity_at);
  await saveCurrent(closed);
  await addRecent(closed);
  void syncWorkPeriodToSupabase(closed);
  trackEvent('work_period_closed', {
    duration_bucket: durationBucket(closed.duration_minutes),
    task_completed_count: closed.task_completed_count,
    task_skipped_count: closed.task_skipped_count,
    breakdown_count: closed.breakdown_count,
    brain_dump_count: closed.brain_dump_count,
    rhythm_completed_count: closed.rhythm_completed_count,
  });
  void updateGlobalProgressAfterActivity('work_period_closed', { userId });
  if (__DEV__) {
    if (__DEV__) console.log('[work-period] closed stale period');
  }
  return closed;
}

export async function updateCurrentWorkPeriod(eventType, metadata = {}) {
  const userId = metadata.userId ?? (await getCurrentUserId());
  if (!userId) return null;

  const nowIso = metadata.activityTime ?? new Date().toISOString();
  const current = await readJson(storageKey(CURRENT_PREFIX, userId), null);
  const next = applyActivity(current, eventType, metadata, nowIso);
  await saveCurrent(next);
  void syncWorkPeriodToSupabase(next);
  trackEvent('work_period_activity', {
    event_type: eventType,
    minutes_since_period_start_bucket: periodStartBucket(next, nowIso),
    source: 'auto',
  });
  return next;
}

export async function trackWorkActivity(eventType, metadata = {}) {
  if (eventType === 'app_opened') {
    const nowMs = Date.now();
    if (nowMs - lastAppOpenedTrackedAt < APP_OPEN_COOLDOWN_MS) {
      return getCurrentWorkPeriod();
    }
    lastAppOpenedTrackedAt = nowMs;
  }

  const userId = metadata.userId ?? (await getCurrentUserId());
  if (!userId) return null;
  const nowIso = metadata.activityTime ?? new Date().toISOString();
  void setLastActiveAt(nowIso, userId).catch((error) => {
    if (__DEV__) {
      console.warn('[reentry] last active update skipped:', error?.message ?? error);
    }
  });
  let current = await readJson(storageKey(CURRENT_PREFIX, userId), null);
  if (current?.ended_at) {
    current = null;
  }
  const gap = current?.last_activity_at ? minutesBetween(current.last_activity_at, nowIso) : Infinity;

  if (!current) {
    current = await startNewWorkPeriod(nowIso, { ...metadata, userId });
  } else if (gap > WORK_PERIOD_GAP_MINUTES) {
    const closed = closePeriod(current, current.last_activity_at);
    await saveCurrent(closed);
    await addRecent(closed);
    void syncWorkPeriodToSupabase(closed);
    trackEvent('work_period_closed', {
      duration_bucket: durationBucket(closed.duration_minutes),
      task_completed_count: closed.task_completed_count,
      task_skipped_count: closed.task_skipped_count,
      breakdown_count: closed.breakdown_count,
      brain_dump_count: closed.brain_dump_count,
      rhythm_completed_count: closed.rhythm_completed_count,
    });
    void updateGlobalProgressAfterActivity('work_period_closed', { userId });
    if (__DEV__) {
      if (__DEV__) console.log('[work-period] closed stale period');
    }
    current = await startNewWorkPeriod(nowIso, { ...metadata, userId });
  } else if (__DEV__) {
    if (__DEV__) console.log('[work-period] continuing current period');
  }

  const updated = await updateCurrentWorkPeriod(eventType, { ...metadata, userId, activityTime: nowIso });
  if (eventType === 'task_completed' || eventType === 'rhythm_completed') {
    void updateGlobalProgressAfterActivity(eventType, { userId });
  }
  void syncQueuedWorkPeriods(userId);
  if (__DEV__) {
    if (__DEV__) console.log('[work-period] activity tracked', { eventType });
  }
  return updated;
}

export async function restoreRecentWorkPeriods(userId) {
  if (!userId) return [];
  try {
    const { data, error } = await supabase
      .from('work_periods')
      .select('*')
      .eq('user_id', userId)
      .order('last_activity_at', { ascending: false })
      .limit(20);
    if (error) throw error;

    const periods = (data ?? []).map(normalizeWorkPeriod);
    await writeJson(storageKey(RECENT_PREFIX, userId), periods);
    const active = periods.find((period) => !period.ended_at);
    if (active) {
      await saveCurrent(active);
    }
    void syncQueuedWorkPeriods(userId);
    return periods;
  } catch (error) {
    if (__DEV__) {
      console.warn('[work-period] restore failed', error?.message ?? error);
    }
    return readJson(storageKey(RECENT_PREFIX, userId), []);
  }
}

export async function getCurrentWorkPeriodStats() {
  const current = await getCurrentWorkPeriod();
  if (!current) {
    return {
      currentWorkPeriodId: null,
      startedAt: null,
      lastActivityAt: null,
      durationMinutesSoFar: 0,
      taskCompletedCount: 0,
      taskSkippedCount: 0,
      breakdownCount: 0,
      brainDumpCount: 0,
      rhythmCompletedCount: 0,
    };
  }

  // TODO: Add momentum score at each minute mark.
  // TODO: Add momentum peak detection and weekly radar insights.
  return {
    currentWorkPeriodId: current.id,
    startedAt: current.started_at,
    lastActivityAt: current.last_activity_at,
    durationMinutesSoFar: minutesBetween(current.started_at, new Date().toISOString()),
    taskCompletedCount: current.task_completed_count,
    taskSkippedCount: current.task_skipped_count,
    breakdownCount: current.breakdown_count,
    brainDumpCount: current.brain_dump_count,
    rhythmCompletedCount: current.rhythm_completed_count,
  };
}
