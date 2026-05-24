import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from './localStore';
import { supabase } from './supabase';

const GLOBAL_PROGRESS_PREFIX = 'drome_global_progress';
const WORK_PERIOD_RECENT_PREFIX = 'drome_recent_work_periods';
const WORK_PERIOD_CURRENT_PREFIX = 'drome_current_work_period';
const RHYTHM_PROGRESS_PREFIX = 'drome_rhythm_progress';
const RHYTHM_COMPLETIONS_PREFIX = 'drome_rhythm_completions';
const DAY_MS = 24 * 60 * 60 * 1000;

function createId() {
  if (typeof Crypto.randomUUID === 'function') return Crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function storageKey(prefix, userId) {
  return `${prefix}_${userId}`;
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

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

function dateKey(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function last30DayKeys(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date(start.getTime() - index * DAY_MS);
    return date.toISOString().slice(0, 10);
  });
}

function uniqueById(items = []) {
  const byId = new Map();
  for (const item of items) {
    const id = item?.id ?? `${item?.rhythm_id ?? item?.task_id ?? 'item'}:${item?.completed_at ?? item?.started_at}`;
    if (!id) continue;
    byId.set(String(id), item);
  }
  return [...byId.values()];
}

function meaningfulWorkPeriod(period = {}) {
  return Number(period.task_completed_count ?? 0) > 0 || Number(period.rhythm_completed_count ?? 0) > 0;
}

function completedTaskDate(task = {}) {
  if (task.completed_at) return task.completed_at;
  if (task.status === 'completed') return task.updated_at ?? task.created_at;
  return null;
}

function consistentDateSet(workPeriods = [], taskCompletions = [], rhythmCompletions = []) {
  const dates = new Set();
  workPeriods.filter(meaningfulWorkPeriod).forEach((period) => {
    const key = dateKey(period.started_at);
    if (key) dates.add(key);
  });
  taskCompletions.forEach((task) => {
    const key = dateKey(completedTaskDate(task));
    if (key) dates.add(key);
  });
  rhythmCompletions.forEach((completion) => {
    const key = dateKey(completion.completed_at);
    if (key) dates.add(key);
  });
  return dates;
}

function bucketNumber(value, thresholds) {
  const number = Number(value ?? 0);
  for (const [limit, label] of thresholds) {
    if (number < limit) return label;
  }
  return thresholds[thresholds.length - 1]?.[1] ?? 'unknown';
}

function normalizeProgress(metrics = {}, userId) {
  const now = new Date().toISOString();
  return {
    id: metrics.id ?? createId(),
    user_id: metrics.user_id ?? userId,
    overall_consistency_rate_30d: Number(metrics.overall_consistency_rate_30d ?? 0),
    consistent_days_30d: Number(metrics.consistent_days_30d ?? 0),
    compounding_score: Number(metrics.compounding_score ?? 100),
    global_personal_best_days: Number(metrics.global_personal_best_days ?? 0),
    current_consistent_run_days: Number(metrics.current_consistent_run_days ?? 0),
    built_rhythm_count: Number(metrics.built_rhythm_count ?? 0),
    locked_in_rhythm_count: Number(metrics.locked_in_rhythm_count ?? 0),
    calculated_at: metrics.calculated_at ?? now,
    created_at: metrics.created_at ?? now,
    updated_at: metrics.updated_at ?? now,
  };
}

async function loadLocalWorkPeriods(userId) {
  const [recent, current] = await Promise.all([
    readJson(storageKey(WORK_PERIOD_RECENT_PREFIX, userId), []),
    readJson(storageKey(WORK_PERIOD_CURRENT_PREFIX, userId), null),
  ]);
  return uniqueById([...(Array.isArray(recent) ? recent : []), current].filter(Boolean));
}

async function loadLocalTasks(userId) {
  const items = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId, { includeDeleted: false });
  return items.map(materializeLocalItem).filter((task) => task?.status === 'completed');
}

async function loadLocalRhythmProgress(userId) {
  return readJson(storageKey(RHYTHM_PROGRESS_PREFIX, userId), []);
}

async function loadLocalRhythmCompletions(userId) {
  return readJson(storageKey(RHYTHM_COMPLETIONS_PREFIX, userId), []);
}

async function loadProgressSources(userId) {
  const [localWorkPeriods, localTasks, localRhythmProgress, localRhythmCompletions] = await Promise.all([
    loadLocalWorkPeriods(userId),
    loadLocalTasks(userId),
    loadLocalRhythmProgress(userId),
    loadLocalRhythmCompletions(userId),
  ]);

  if (!(await isOnline())) {
    return {
      workPeriods: localWorkPeriods,
      taskCompletions: localTasks,
      rhythmProgressRows: localRhythmProgress,
      rhythmCompletions: localRhythmCompletions,
    };
  }

  const since = new Date(Date.now() - 180 * DAY_MS).toISOString();
  try {
    const [workPeriodsResult, tasksResult, rhythmProgressResult, rhythmCompletionsResult] = await Promise.all([
      supabase.from('work_periods').select('*').eq('user_id', userId).gte('started_at', since),
      supabase.from('tasks').select('*').eq('user_id', userId).eq('status', 'completed').gte('completed_at', since),
      supabase.from('rhythm_progress').select('*').eq('user_id', userId),
      supabase.from('rhythm_completions').select('*').eq('user_id', userId).gte('completed_at', since),
    ]);
    return {
      workPeriods: uniqueById([...localWorkPeriods, ...(workPeriodsResult.data ?? [])]),
      taskCompletions: uniqueById([...localTasks, ...(tasksResult.data ?? [])]),
      rhythmProgressRows: uniqueById([...localRhythmProgress, ...(rhythmProgressResult.data ?? [])]),
      rhythmCompletions: uniqueById([...localRhythmCompletions, ...(rhythmCompletionsResult.data ?? [])]),
    };
  } catch {
    return {
      workPeriods: localWorkPeriods,
      taskCompletions: localTasks,
      rhythmProgressRows: localRhythmProgress,
      rhythmCompletions: localRhythmCompletions,
    };
  }
}

export function calculateOverallConsistencyRate(workPeriods = [], taskCompletions = [], rhythmCompletions = []) {
  const dates = consistentDateSet(workPeriods, taskCompletions, rhythmCompletions);
  const windowKeys = new Set(last30DayKeys());
  const consistentDays = [...dates].filter((key) => windowKeys.has(key)).length;
  return {
    consistent_days_30d: consistentDays,
    overall_consistency_rate_30d: Math.round((consistentDays / 30) * 100),
  };
}

export function calculateCompoundingScore(workPeriods = [], taskCompletions = [], rhythmCompletions = []) {
  const completionPeriods = workPeriods.filter(meaningfulWorkPeriod).length;
  return 100 + taskCompletions.length * 2 + rhythmCompletions.length * 2 + completionPeriods;
}

export function calculateGlobalPersonalBest(workPeriods = [], taskCompletions = [], rhythmCompletions = []) {
  const dates = consistentDateSet(workPeriods, taskCompletions, rhythmCompletions);
  let best = 0;
  let current = 0;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let offset = 179; offset >= 0; offset -= 1) {
    const key = new Date(today.getTime() - offset * DAY_MS).toISOString().slice(0, 10);
    if (dates.has(key)) {
      current += 1;
      best = Math.max(best, current);
    } else {
      current = 0;
    }
  }

  let currentRun = 0;
  for (let offset = 0; offset < 180; offset += 1) {
    const key = new Date(today.getTime() - offset * DAY_MS).toISOString().slice(0, 10);
    if (!dates.has(key)) break;
    currentRun += 1;
  }
  return {
    global_personal_best_days: best,
    current_consistent_run_days: currentRun,
  };
}

export function calculateBuiltRhythmCounts(rhythmProgressRows = []) {
  return rhythmProgressRows.reduce(
    (counts, row) => {
      if (row?.tier_badge === 'Built') counts.built_rhythm_count += 1;
      if (row?.tier_badge === 'Locked In') counts.locked_in_rhythm_count += 1;
      return counts;
    },
    { built_rhythm_count: 0, locked_in_rhythm_count: 0 },
  );
}

export async function syncGlobalProgressToSupabase(metrics) {
  if (!metrics?.user_id || !(await isOnline())) return { ok: false, queued: false };
  try {
    const payload = {
      id: metrics.id,
      user_id: metrics.user_id,
      overall_consistency_rate_30d: metrics.overall_consistency_rate_30d,
      consistent_days_30d: metrics.consistent_days_30d,
      compounding_score: metrics.compounding_score,
      global_personal_best_days: metrics.global_personal_best_days,
      current_consistent_run_days: metrics.current_consistent_run_days,
      built_rhythm_count: metrics.built_rhythm_count,
      locked_in_rhythm_count: metrics.locked_in_rhythm_count,
      calculated_at: metrics.calculated_at,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabase
      .from('global_progress')
      .upsert(payload, { onConflict: 'user_id' })
      .select('*')
      .single();
    if (error) throw error;
    if (__DEV__) console.log('[global-progress] sync success');
    return { ok: true, data };
  } catch (error) {
    if (__DEV__) {
      console.warn('[global-progress] sync error', {
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
    }
    return { ok: false };
  }
}

export async function calculateGlobalProgress(userId) {
  if (!userId) return null;
  if (__DEV__) console.log('[global-progress] calculating');
  const { workPeriods, taskCompletions, rhythmProgressRows, rhythmCompletions } = await loadProgressSources(userId);
  const consistency = calculateOverallConsistencyRate(workPeriods, taskCompletions, rhythmCompletions);
  const compoundingScore = calculateCompoundingScore(workPeriods, taskCompletions, rhythmCompletions);
  const personalBest = calculateGlobalPersonalBest(workPeriods, taskCompletions, rhythmCompletions);
  const rhythmCounts = calculateBuiltRhythmCounts(rhythmProgressRows);
  const metrics = normalizeProgress(
    {
      user_id: userId,
      ...consistency,
      compounding_score: compoundingScore,
      ...personalBest,
      ...rhythmCounts,
      calculated_at: new Date().toISOString(),
    },
    userId,
  );
  if (__DEV__) {
    if (__DEV__) console.log('[global-progress] consistent days 30d', metrics.consistent_days_30d);
    if (__DEV__) console.log('[global-progress] consistency rate', metrics.overall_consistency_rate_30d);
    if (__DEV__) console.log('[global-progress] compounding score', metrics.compounding_score);
    if (__DEV__) console.log('[global-progress] personal best', metrics.global_personal_best_days);
    if (__DEV__) console.log('[global-progress] built rhythm count', metrics.built_rhythm_count);
    if (__DEV__) console.log('[global-progress] locked in rhythm count', metrics.locked_in_rhythm_count);
  }
  await writeJson(storageKey(GLOBAL_PROGRESS_PREFIX, userId), metrics);
  void syncGlobalProgressToSupabase(metrics);
  return metrics;
}

export async function getGlobalProgress(userId) {
  if (!userId) return null;
  return readJson(storageKey(GLOBAL_PROGRESS_PREFIX, userId), null);
}

export async function getRecentWorkSummary(userId) {
  if (!userId) {
    return {
      work_period_count: 0,
      task_completed_count: 0,
      rhythm_completed_count: 0,
    };
  }
  const since = new Date(Date.now() - 7 * DAY_MS).toISOString();
  let periods = (await loadLocalWorkPeriods(userId)).filter(
    (period) => new Date(period.started_at).getTime() >= new Date(since).getTime(),
  );

  if (await isOnline()) {
    try {
      const { data, error } = await supabase
        .from('work_periods')
        .select('*')
        .eq('user_id', userId)
        .gte('started_at', since);
      if (!error && Array.isArray(data)) {
        periods = uniqueById([...periods, ...data]);
      }
    } catch {
      // Local work period data is enough for a preview.
    }
  }

  return periods.reduce(
    (summary, period) => ({
      work_period_count: summary.work_period_count + 1,
      task_completed_count: summary.task_completed_count + Number(period.task_completed_count ?? 0),
      rhythm_completed_count: summary.rhythm_completed_count + Number(period.rhythm_completed_count ?? 0),
    }),
    {
      work_period_count: 0,
      task_completed_count: 0,
      rhythm_completed_count: 0,
    },
  );
}

export async function restoreGlobalProgress(userId) {
  if (!userId) return null;
  let remote = null;
  if (await isOnline()) {
    try {
      const { data, error } = await supabase.from('global_progress').select('*').eq('user_id', userId).maybeSingle();
      if (!error && data) remote = normalizeProgress(data, userId);
    } catch {
      remote = null;
    }
  }
  const calculated = await calculateGlobalProgress(userId);
  const next = normalizeProgress(
    new Date(remote?.calculated_at ?? 0).getTime() > new Date(calculated?.calculated_at ?? 0).getTime()
      ? remote
      : calculated,
    userId,
  );
  await writeJson(storageKey(GLOBAL_PROGRESS_PREFIX, userId), next);
  return next;
}

export async function updateGlobalProgressAfterActivity(eventType, metadata = {}) {
  const meaningfulEvents = new Set(['task_completed', 'rhythm_completed', 'work_period_closed', 'rhythm_progress_updated']);
  if (!meaningfulEvents.has(eventType)) return null;
  const userId = metadata.userId ?? metadata.user_id;
  if (!userId) return null;
  const metrics = await calculateGlobalProgress(userId);
  trackEvent('global_progress_updated', {
    consistency_rate_bucket: bucketNumber(metrics?.overall_consistency_rate_30d, [
      [25, '0_24'],
      [50, '25_49'],
      [75, '50_74'],
      [101, '75_plus'],
    ]),
    compounding_score_bucket: bucketNumber(metrics?.compounding_score, [
      [110, '100_109'],
      [150, '110_149'],
      [250, '150_249'],
      [Infinity, '250_plus'],
    ]),
    personal_best_bucket: bucketNumber(metrics?.global_personal_best_days, [
      [2, '0_1'],
      [4, '2_3'],
      [8, '4_7'],
      [Infinity, '8_plus'],
    ]),
    built_rhythm_count_bucket: bucketNumber(metrics?.built_rhythm_count, [
      [1, '0'],
      [3, '1_2'],
      [6, '3_5'],
      [Infinity, '6_plus'],
    ]),
    locked_in_rhythm_count_bucket: bucketNumber(metrics?.locked_in_rhythm_count, [
      [1, '0'],
      [3, '1_2'],
      [6, '3_5'],
      [Infinity, '6_plus'],
    ]),
    source_event_type: eventType,
  });
  return metrics;
}
