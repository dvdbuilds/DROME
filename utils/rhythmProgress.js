import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { dedupeRhythmsById } from './dedupe';
import { updateGlobalProgressAfterActivity } from './globalProgress';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from './localStore';
import { supabase } from './supabase';

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;
const PROGRESS_PREFIX = 'drome_rhythm_progress';
const COMPLETION_PREFIX = 'drome_rhythm_completions';
const QUEUE_PREFIX = 'drome_rhythm_progress_queue';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIER_ORDER = ['No Signal', 'First Signal', 'Returning', 'Holding', 'Built', 'Locked In'];

function storageKey(prefix, userId) {
  return `${prefix}_${userId}`;
}

function createId() {
  if (typeof Crypto.randomUUID === 'function') return Crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function rhythmKey(rhythmOrId) {
  if (typeof rhythmOrId === 'string') return rhythmOrId;
  return rhythmOrId?.remote_id ?? rhythmOrId?.id ?? rhythmOrId?.local_id ?? null;
}

function remoteRhythmId(rhythmOrId) {
  const id = rhythmKey(rhythmOrId);
  return UUID_PATTERN.test(String(id ?? '')) ? id : null;
}

function startOfDay(dateValue) {
  const date = new Date(dateValue);
  date.setHours(0, 0, 0, 0);
  return date;
}

function dateKey(dateValue) {
  return startOfDay(dateValue).toISOString().slice(0, 10);
}

function daysBetween(start, end) {
  return Math.max(0, Math.floor((startOfDay(end).getTime() - startOfDay(start).getTime()) / DAY_MS));
}

function clampWindowStart(rhythm, now) {
  const created = rhythm?.created_at ? startOfDay(rhythm.created_at) : startOfDay(now);
  const windowStart = new Date(startOfDay(now).getTime() - (WINDOW_DAYS - 1) * DAY_MS);
  return created > windowStart ? created : windowStart;
}

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

async function readJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    if (__DEV__) console.warn('[rhythm-progress] storage read failed', error?.message ?? error);
    return fallback;
  }
}

async function writeJson(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

function normalizeCompletion(completion = {}, rhythm, userId) {
  const completedAt = completion.completed_at ?? new Date().toISOString();
  return {
    id: completion.id ?? createId(),
    user_id: completion.user_id ?? userId ?? rhythm?.user_id,
    rhythm_id: completion.rhythm_id ?? rhythmKey(rhythm),
    remote_rhythm_id: completion.remote_rhythm_id ?? remoteRhythmId(rhythm),
    completed_at: completedAt,
    due_key: completion.due_key ?? dateKey(completedAt),
    source: completion.source ?? 'app',
    created_at: completion.created_at ?? new Date().toISOString(),
  };
}

function normalizeProgress(progress = {}, rhythm, userId) {
  const now = new Date().toISOString();
  return {
    id: progress.id ?? createId(),
    user_id: progress.user_id ?? userId ?? rhythm?.user_id,
    rhythm_id: progress.rhythm_id ?? rhythmKey(rhythm),
    remote_rhythm_id: progress.remote_rhythm_id ?? remoteRhythmId(rhythm),
    consistency_rate_30d: progress.consistency_rate_30d ?? null,
    eligible_count_30d: Number(progress.eligible_count_30d ?? 0),
    completed_count_30d: Number(progress.completed_count_30d ?? 0),
    tier_badge: progress.tier_badge ?? 'No Signal',
    next_signal: progress.next_signal ?? 'No signal yet.',
    personal_best_count: Number(progress.personal_best_count ?? 0),
    current_run_count: Number(progress.current_run_count ?? 0),
    last_completed_at: progress.last_completed_at ?? null,
    last_eligible_at: progress.last_eligible_at ?? null,
    recovery_window_open: progress.recovery_window_open === true,
    calculated_at: progress.calculated_at ?? now,
    created_at: progress.created_at ?? now,
    updated_at: progress.updated_at ?? now,
  };
}

async function loadActiveRhythmsForProgress(userId) {
  const localRhythms = (await getLocalItems(LOCAL_COLLECTIONS.rhythms, userId))
    .map(materializeLocalItem)
    .filter((rhythm) => rhythm?.status === 'active' && !rhythm.deleted_at);

  if (!(await isOnline())) {
    return dedupeRhythmsById(localRhythms);
  }

  try {
    const { data, error } = await supabase
      .from('rhythms')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active');
    if (error) throw error;
    return dedupeRhythmsById([...(data ?? []), ...localRhythms]);
  } catch {
    return dedupeRhythmsById(localRhythms);
  }
}

function expectedWeeklyFlexible(rhythm, start, now) {
  const target = Math.max(1, Number(rhythm?.target_frequency_count) || 1);
  const days = daysBetween(start, now) + 1;
  return Math.max(1, Math.ceil(days / 7) * target);
}

function countWeeklyFixed(rhythm, start, now) {
  const fixedDays = Array.isArray(rhythm?.fixed_days) && rhythm.fixed_days.length
    ? rhythm.fixed_days.map(Number)
    : [new Date(rhythm?.created_at ?? now).getDay()];
  let count = 0;
  let lastEligibleAt = null;
  for (let time = startOfDay(start).getTime(); time <= startOfDay(now).getTime(); time += DAY_MS) {
    const date = new Date(time);
    if (fixedDays.includes(date.getDay())) {
      count += 1;
      lastEligibleAt = date.toISOString();
    }
  }
  return { count, lastEligibleAt };
}

function completionWindow(completions, start, now) {
  const startTime = startOfDay(start).getTime();
  const endTime = startOfDay(now).getTime() + DAY_MS - 1;
  const byDueKey = new Set();
  const filtered = [];
  for (const completion of completions ?? []) {
    const time = new Date(completion.completed_at).getTime();
    if (!Number.isFinite(time) || time < startTime || time > endTime) continue;
    const key = completion.due_key ?? dateKey(completion.completed_at);
    if (byDueKey.has(key)) continue;
    byDueKey.add(key);
    filtered.push(completion);
  }
  return filtered;
}

export function calculateRhythmConsistencyRate(rhythm, completions = [], now = new Date()) {
  if (__DEV__) console.log('[rhythm-progress] calculating');
  const start = clampWindowStart(rhythm, now);
  const frequency = rhythm?.frequency ?? 'daily';
  let eligibleCount = 0;
  let lastEligibleAt = null;

  if (frequency === 'daily') {
    eligibleCount = Math.min(WINDOW_DAYS, daysBetween(start, now) + 1);
    lastEligibleAt = startOfDay(now).toISOString();
  } else if (frequency === 'weekly' && rhythm?.scheduling_style === 'fixed') {
    const fixed = countWeeklyFixed(rhythm, start, now);
    eligibleCount = fixed.count;
    lastEligibleAt = fixed.lastEligibleAt;
  } else if (frequency === 'weekly') {
    eligibleCount = expectedWeeklyFlexible(rhythm, start, now);
    lastEligibleAt = startOfDay(now).toISOString();
  } else if (frequency === 'monthly') {
    eligibleCount = Math.max(1, Math.ceil((daysBetween(start, now) + 1) / 30));
    lastEligibleAt = startOfDay(now).toISOString();
  } else if (frequency === 'yearly') {
    eligibleCount = daysBetween(start, now) >= 0 ? 1 : 0;
    lastEligibleAt = startOfDay(now).toISOString();
  } else {
    // TODO: richer custom recurrence windows.
    eligibleCount = Math.min(WINDOW_DAYS, daysBetween(start, now) + 1);
    lastEligibleAt = startOfDay(now).toISOString();
  }

  const completedCount = Math.min(completionWindow(completions, start, now).length, eligibleCount);
  const consistencyRate = eligibleCount > 0 ? Math.round((completedCount / eligibleCount) * 100) : null;
  if (__DEV__) {
    if (__DEV__) console.log('[rhythm-progress] eligible count', eligibleCount);
    if (__DEV__) console.log('[rhythm-progress] completed count', completedCount);
    if (__DEV__) console.log('[rhythm-progress] consistency rate', consistencyRate);
  }
  return {
    consistency_rate_30d: consistencyRate,
    eligible_count_30d: eligibleCount,
    completed_count_30d: completedCount,
    last_eligible_at: lastEligibleAt,
  };
}

export function calculateRhythmTierBadge(metrics) {
  const eligible = Number(metrics?.eligible_count_30d ?? 0);
  const completed = Number(metrics?.completed_count_30d ?? 0);
  const rate = Number(metrics?.consistency_rate_30d ?? 0);
  let badge = 'No Signal';
  if (eligible < 2) {
    badge = completed >= 1 ? 'First Signal' : 'No Signal';
  } else if (eligible < 5) {
    badge = completed >= 2 ? 'Returning' : 'First Signal';
  } else if (rate >= 85 && completed >= 10) {
    badge = 'Locked In';
  } else if (rate >= 70 && completed >= 7) {
    badge = 'Built';
  } else if (rate >= 50) {
    badge = 'Holding';
  } else if (rate >= 25) {
    badge = 'Returning';
  } else {
    badge = completed >= 1 ? 'First Signal' : 'No Signal';
  }
  if (__DEV__) console.log('[rhythm-progress] tier badge', badge);
  return badge;
}

function nextTier(metrics) {
  const badge = metrics?.tier_badge ?? 'No Signal';
  if (badge === 'Holding') return 'Built';
  if (badge === 'Built') return 'Locked In';
  return null;
}

export function calculateRhythmNextSignal(_rhythm, metrics) {
  if (metrics?.recovery_window_open) {
    return 'Recovery window open. One return gets this back in motion.';
  }
  const badge = metrics?.tier_badge ?? 'No Signal';
  const upgrade = nextTier(metrics);
  if (upgrade === 'Built') return "You're close to Built.";
  if (upgrade === 'Locked In') return 'One completion can move this toward Locked In.';
  switch (badge) {
    case 'No Signal':
      return 'Complete it once to create the first signal.';
    case 'First Signal':
      return 'Repeat it once more to start proving the rhythm.';
    case 'Returning':
      return 'One more completion keeps this rhythm moving.';
    case 'Holding':
      return 'Complete this next time to keep the rhythm holding.';
    case 'Built':
      return 'Keep showing up to push this toward Locked In.';
    case 'Locked In':
      return 'Protect the rhythm you have built.';
    default:
      return 'One return gets this rhythm moving.';
  }
}

export function calculateRhythmPersonalBest(rhythm, completions = []) {
  const sorted = [...(completions ?? [])].sort(
    (a, b) => new Date(a.completed_at).getTime() - new Date(b.completed_at).getTime(),
  );
  const gapLimit = rhythm?.frequency === 'weekly' ? 10 : rhythm?.frequency === 'monthly' ? 40 : 2;
  let best = Number(rhythm?.longest_streak ?? 0);
  let current = 0;
  let previous = null;
  for (const completion of sorted) {
    const currentDate = startOfDay(completion.completed_at);
    if (!previous || daysBetween(previous, currentDate) <= gapLimit) {
      current += 1;
    } else {
      current = 1;
    }
    best = Math.max(best, current);
    previous = currentDate;
  }
  return { personal_best_count: best, current_run_count: current };
}

export function calculateRhythmProgress(rhythm, completions = [], now = new Date()) {
  const metrics = calculateRhythmConsistencyRate(rhythm, completions, now);
  const best = calculateRhythmPersonalBest(rhythm, completions);
  const sortedCompletionTimes = completions
    .map((completion) => completion.completed_at)
    .filter(Boolean)
    .sort();
  const lastCompletedAt =
    sortedCompletionTimes[sortedCompletionTimes.length - 1] ?? rhythm?.last_completed_at ?? null;
  const lastEligibleTime = metrics.last_eligible_at ? new Date(metrics.last_eligible_at).getTime() : 0;
  const lastCompletedTime = lastCompletedAt ? new Date(lastCompletedAt).getTime() : 0;
  const recoveryWindowOpen = Boolean(lastEligibleTime && lastCompletedTime && lastEligibleTime > lastCompletedTime);
  const tierBadge = calculateRhythmTierBadge(metrics);
  const progress = {
    rhythm_id: rhythmKey(rhythm),
    remote_rhythm_id: remoteRhythmId(rhythm),
    consistency_rate_30d: metrics.consistency_rate_30d,
    eligible_count_30d: metrics.eligible_count_30d,
    completed_count_30d: metrics.completed_count_30d,
    tier_badge: tierBadge,
    next_signal: calculateRhythmNextSignal(rhythm, {
      ...metrics,
      ...best,
      tier_badge: tierBadge,
      recovery_window_open: recoveryWindowOpen,
    }),
    personal_best_count: best.personal_best_count,
    current_run_count: best.current_run_count,
    last_completed_at: lastCompletedAt,
    last_eligible_at: metrics.last_eligible_at,
    recovery_window_open: recoveryWindowOpen,
    calculated_at: new Date(now).toISOString(),
  };
  return progress;
}

async function getLocalCompletions(userId) {
  return readJson(storageKey(COMPLETION_PREFIX, userId), []);
}

async function setLocalCompletions(userId, completions) {
  await writeJson(storageKey(COMPLETION_PREFIX, userId), completions.slice(-500));
}

async function getLocalProgress(userId) {
  return readJson(storageKey(PROGRESS_PREFIX, userId), []);
}

async function setLocalProgress(userId, progressItems) {
  await writeJson(storageKey(PROGRESS_PREFIX, userId), progressItems.slice(-500));
}

function rateBucket(rate) {
  if (rate === null || rate === undefined) return 'none';
  if (rate < 25) return '0_24';
  if (rate < 50) return '25_49';
  if (rate < 70) return '50_69';
  if (rate < 85) return '70_84';
  return '85_plus';
}

function countBucket(count) {
  const value = Number(count ?? 0);
  if (value < 2) return 'under_2';
  if (value < 5) return '2_4';
  if (value < 10) return '5_9';
  return '10_plus';
}

async function queueProgressSync(item) {
  if (!item?.user_id) return;
  const key = storageKey(QUEUE_PREFIX, item.user_id);
  const queue = await readJson(key, []);
  await writeJson(key, [...queue.filter((entry) => entry.id !== item.id), item].slice(-200));
}

export async function syncRhythmProgressToSupabase(progress) {
  if (!progress?.user_id || !progress.remote_rhythm_id || !(await isOnline())) {
    await queueProgressSync(progress);
    return { ok: false, queued: true };
  }
  try {
    const { error } = await supabase.from('rhythm_progress').upsert(
      {
        id: UUID_PATTERN.test(String(progress.id ?? '')) ? progress.id : undefined,
        user_id: progress.user_id,
        rhythm_id: progress.remote_rhythm_id,
        consistency_rate_30d: progress.consistency_rate_30d,
        eligible_count_30d: progress.eligible_count_30d,
        completed_count_30d: progress.completed_count_30d,
        tier_badge: progress.tier_badge,
        next_signal: progress.next_signal,
        personal_best_count: progress.personal_best_count,
        current_run_count: progress.current_run_count,
        last_completed_at: progress.last_completed_at,
        last_eligible_at: progress.last_eligible_at,
        recovery_window_open: progress.recovery_window_open,
        calculated_at: progress.calculated_at,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,rhythm_id' },
    );
    if (error) throw error;
    if (__DEV__) console.log('[rhythm-progress] sync success');
    return { ok: true };
  } catch (error) {
    await queueProgressSync(progress);
    if (__DEV__) {
      console.warn('[rhythm-progress] sync error', {
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
    }
    return { ok: false, queued: true };
  }
}

async function syncCompletionToSupabase(completion) {
  if (!completion?.user_id || !completion.remote_rhythm_id || !(await isOnline())) return;
  try {
    const payload = {
      id: UUID_PATTERN.test(String(completion.id ?? '')) ? completion.id : undefined,
      user_id: completion.user_id,
      rhythm_id: completion.remote_rhythm_id,
      completed_at: completion.completed_at,
      due_key: completion.due_key,
      source: completion.source,
      created_at: completion.created_at,
    };
    if (completion.due_key) {
      await supabase
        .from('rhythm_completions')
        .upsert(payload, { onConflict: 'user_id,rhythm_id,due_key' });
    } else {
      await supabase.from('rhythm_completions').insert(payload);
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('[rhythm-progress] completion sync error', {
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
    }
  }
}

async function syncLocalCompletions(userId, completions = []) {
  if (!userId || !(await isOnline())) return;
  for (const completion of completions) {
    await syncCompletionToSupabase(completion);
  }
}

async function syncQueuedProgress(userId) {
  if (!userId || !(await isOnline())) return;
  const key = storageKey(QUEUE_PREFIX, userId);
  const queue = await readJson(key, []);
  const remaining = [];
  for (const item of queue) {
    if (!item.remote_rhythm_id) {
      remaining.push(item);
      continue;
    }
    try {
      const { error } = await supabase.from('rhythm_progress').upsert(
        {
          id: UUID_PATTERN.test(String(item.id ?? '')) ? item.id : undefined,
          user_id: item.user_id,
          rhythm_id: item.remote_rhythm_id,
          consistency_rate_30d: item.consistency_rate_30d,
          eligible_count_30d: item.eligible_count_30d,
          completed_count_30d: item.completed_count_30d,
          tier_badge: item.tier_badge,
          next_signal: item.next_signal,
          personal_best_count: item.personal_best_count,
          current_run_count: item.current_run_count,
          last_completed_at: item.last_completed_at,
          last_eligible_at: item.last_eligible_at,
          recovery_window_open: item.recovery_window_open,
          calculated_at: item.calculated_at,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,rhythm_id' },
      );
      if (error) throw error;
    } catch {
      remaining.push(item);
    }
  }
  await writeJson(key, remaining);
}

async function saveProgressLocal(progress) {
  const items = await getLocalProgress(progress.user_id);
  const progressKey = progress.remote_rhythm_id ?? progress.rhythm_id;
  const next = [
    normalizeProgress(progress),
    ...items.filter((item) => (item.remote_rhythm_id ?? item.rhythm_id) !== progressKey),
  ];
  await setLocalProgress(progress.user_id, next);
}

function inferredCompletionsForRhythm(rhythm, userId) {
  if (!rhythm?.last_completed_at) return [];
  return [
    normalizeCompletion(
      {
        rhythm_id: rhythmKey(rhythm),
        remote_rhythm_id: remoteRhythmId(rhythm),
        completed_at: rhythm.last_completed_at,
        due_key: rhythm.last_completed_due_key ?? dateKey(rhythm.last_completed_at),
        source: 'backfill',
      },
      rhythm,
      userId,
    ),
  ];
}

export async function updateRhythmProgressAfterCompletion(rhythm, options = {}) {
  const userId = options.userId ?? rhythm?.user_id;
  if (!userId || !rhythm) return null;
  const completion = normalizeCompletion(
    {
      rhythm_id: rhythmKey(rhythm),
      remote_rhythm_id: remoteRhythmId(rhythm),
      completed_at: options.completedAt ?? rhythm.last_completed_at ?? new Date().toISOString(),
      due_key: options.dueKey ?? rhythm.last_completed_due_key ?? null,
    },
    rhythm,
    userId,
  );
  const completions = await getLocalCompletions(userId);
  const dedupeKey = `${completion.rhythm_id}:${completion.due_key ?? dateKey(completion.completed_at)}`;
  const nextCompletions = [
    ...completions.filter((item) => `${item.rhythm_id}:${item.due_key ?? dateKey(item.completed_at)}` !== dedupeKey),
    completion,
  ];
  await setLocalCompletions(userId, nextCompletions);
  void syncCompletionToSupabase(completion);

  const previous = (await getLocalProgress(userId)).find((item) => item.rhythm_id === rhythmKey(rhythm));
  const progress = normalizeProgress(
    calculateRhythmProgress(
      rhythm,
      nextCompletions.filter((item) => item.rhythm_id === rhythmKey(rhythm)),
      new Date(),
    ),
    rhythm,
    userId,
  );
  await saveProgressLocal(progress);
  void syncRhythmProgressToSupabase(progress);
  trackEvent('rhythm_progress_updated', {
    tier_badge: progress.tier_badge,
    consistency_rate_bucket: rateBucket(progress.consistency_rate_30d),
    eligible_count_bucket: countBucket(progress.eligible_count_30d),
    recovery_window_open: progress.recovery_window_open,
    source_event: 'rhythm_completed',
  });
  void updateGlobalProgressAfterActivity('rhythm_progress_updated', { userId });
  if (previous?.tier_badge && previous.tier_badge !== progress.tier_badge) {
    trackEvent('rhythm_tier_changed', {
      from_tier: previous.tier_badge,
      to_tier: progress.tier_badge,
      consistency_rate_bucket: rateBucket(progress.consistency_rate_30d),
    });
  }
  return progress;
}

export async function ensureProgressForAllRhythms(userId, rhythms = []) {
  if (!userId) return [];
  if (__DEV__) console.log('[rhythm-progress] backfill start');
  const activeRhythms = rhythms.length ? dedupeRhythmsById(rhythms) : await loadActiveRhythmsForProgress(userId);
  if (__DEV__) console.log('[rhythm-progress] active rhythm count', activeRhythms.length);

  let completions = await getLocalCompletions(userId);
  const localProgress = await getLocalProgress(userId);
  let remoteProgress = [];
  if (await isOnline()) {
    await syncLocalCompletions(userId, completions);
    await syncQueuedProgress(userId);
    try {
      const [completionResult, progressResult] = await Promise.all([
        supabase
          .from('rhythm_completions')
          .select('*')
          .eq('user_id', userId)
          .order('completed_at', { ascending: true })
          .limit(500),
        supabase.from('rhythm_progress').select('*').eq('user_id', userId),
      ]);
      if (!completionResult.error && Array.isArray(completionResult.data)) {
        completions = [
          ...completions,
          ...completionResult.data.map((item) => normalizeCompletion({
            ...item,
            remote_rhythm_id: item.rhythm_id,
          })),
        ];
        const seen = new Set();
        completions = completions.filter((item) => {
          const key = `${item.rhythm_id}:${item.due_key ?? item.completed_at}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        await setLocalCompletions(userId, completions);
      }
      if (!progressResult.error && Array.isArray(progressResult.data)) {
        remoteProgress = progressResult.data.map((item) =>
          normalizeProgress({ ...item, remote_rhythm_id: item.rhythm_id }),
        );
      }
    } catch (error) {
      if (__DEV__) console.warn('[rhythm-progress] restore failed', error?.message ?? error);
    }
  }

  if (__DEV__) console.log('[rhythm-progress] existing progress count', localProgress.length + remoteProgress.length);

  const existingKeys = new Set(
    [...localProgress, ...remoteProgress].map((item) => item.remote_rhythm_id ?? item.rhythm_id).filter(Boolean),
  );
  let createdMissing = 0;
  const calculated = activeRhythms.map((rhythm) => {
    const key = rhythmKey(rhythm);
    const remote = remoteRhythmId(rhythm);
    let related = completions.filter((item) => item.rhythm_id === key || (remote && item.remote_rhythm_id === remote));
    if (related.length === 0) {
      related = inferredCompletionsForRhythm(rhythm, userId);
      if (related.length > 0) {
        completions = [...completions, ...related];
      }
    }
    const progressKey = remote ?? key;
    if (progressKey && !existingKeys.has(progressKey)) {
      createdMissing += 1;
    }
    return normalizeProgress(calculateRhythmProgress(rhythm, related, new Date()), rhythm, userId);
  });
  if (createdMissing > 0) {
    await setLocalCompletions(userId, completions);
  }
  const byKey = new Map([...localProgress, ...remoteProgress].map((item) => [item.remote_rhythm_id ?? item.rhythm_id, item]));
  calculated.forEach((item) => byKey.set(item.remote_rhythm_id ?? item.rhythm_id, item));
  const merged = [...byKey.values()];
  await setLocalProgress(userId, merged);
  calculated.forEach((item) => {
    void syncRhythmProgressToSupabase(item);
  });
  if (__DEV__) {
    if (__DEV__) console.log('[rhythm-progress] created missing progress count', createdMissing);
    if (__DEV__) console.log('[rhythm-progress] backfill complete');
  }
  merged.forEach((item) => {
    trackEvent('rhythm_progress_updated', {
      tier_badge: item.tier_badge,
      consistency_rate_bucket: rateBucket(item.consistency_rate_30d),
      eligible_count_bucket: countBucket(item.eligible_count_30d),
      recovery_window_open: item.recovery_window_open,
      source_event: 'restore',
    });
  });
  return merged;
}

export async function restoreRhythmProgress(userId, rhythms = []) {
  return ensureProgressForAllRhythms(userId, rhythms);
}

export function progressForRhythm(progressItems = [], rhythm) {
  const key = rhythmKey(rhythm);
  const remote = remoteRhythmId(rhythm);
  return progressItems.find((item) => item.rhythm_id === key || (remote && item.remote_rhythm_id === remote)) ?? null;
}

export { TIER_ORDER };
