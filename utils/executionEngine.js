import AsyncStorage from '@react-native-async-storage/async-storage';

import { trackEvent } from './analytics';
import { analyzeTaskActionability } from './actionability';

const MOMENTUM_KEY = 'drome_execution_momentum_state';
const DEFAULT_MOMENTUM = 20;
const DEFAULT_STATE = {
  momentum: DEFAULT_MOMENTUM,
  consecutiveCompletions: 0,
  consecutiveSkips: 0,
  levelOneTasksShown: 0,
  currentFloorLevel: 1,
  lastActiveAt: null,
  updatedAt: null,
};

const COMPLETION_DELTAS = {
  1: 8,
  2: 12,
  3: 18,
  4: 22,
  5: 28,
};

const RHYTHM_URGENCY_BOOSTS = {
  low: 5,
  medium: 12,
  high: 22,
  critical: 35,
};

const TIME_BUCKETS = {
  morning: [5, 12],
  afternoon: [12, 17],
  evening: [17, 21],
  night: [21, 29],
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function numericLevel(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.round(number);
  return rounded >= 1 && rounded <= 5 ? rounded : null;
}

function normalizeImportance(value) {
  return String(value ?? '').trim().toLowerCase();
}

function normalizeDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function ageHours(value, now = new Date()) {
  const date = normalizeDate(value);
  if (!date) return null;
  return (new Date(now).getTime() - date.getTime()) / (60 * 60 * 1000);
}

function currentHour(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date().getHours() : date.getHours();
}

function getMomentumBucket(momentum) {
  if (momentum <= 29) return '0_29';
  if (momentum <= 59) return '30_59';
  return '60_100';
}

function getTimeBucketForHour(hour) {
  const adjustedHour = hour < 5 ? hour + 24 : hour;
  if (adjustedHour >= 5 && adjustedHour < 12) return 'morning';
  if (adjustedHour >= 12 && adjustedHour < 17) return 'afternoon';
  if (adjustedHour >= 17 && adjustedHour < 21) return 'evening';
  return 'night';
}

function strongestBucketMatches(profile = {}, now = new Date()) {
  let bucket = String(profile.strongest_time_bucket ?? profile.behavioral_profile_summary?.strongest_time_bucket ?? '')
    .trim()
    .toLowerCase();
  if (!bucket && Array.isArray(profile.peak_hours) && profile.peak_hours.length > 0) {
    bucket = getTimeBucketForHour(Number(profile.peak_hours[0]));
  }
  return Boolean(bucket) && getTimeBucketForHour(currentHour(now)) === bucket;
}

function preferredTimeMatches(preferredTime, now = new Date()) {
  const normalized = String(preferredTime ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'anytime') return false;
  const window = TIME_BUCKETS[normalized];
  if (!window) return false;
  let hour = currentHour(now);
  if (window[1] > 24 && hour < 5) {
    hour += 24;
  }
  return hour >= window[0] && hour < window[1];
}

function arrayIncludesNumber(values, number) {
  return Array.isArray(values) && values.some((value) => Number(value) === number);
}

function isInactiveTask(task = {}) {
  const status = String(task.status ?? '').trim().toLowerCase();
  return (
    Boolean(task.deleted_at || task.archived_at) ||
    ['completed', 'complete', 'done', 'archived', 'deleted', 'paused'].includes(status) ||
    task.is_actionable === false
  );
}

function isRhythmExecutionItem(task = {}) {
  return task.type === 'rhythm' || task.type === 'rhythm_instance' || task.source === 'rhythm';
}

function getActionabilityReason(task = {}) {
  if (task.is_actionable === false) {
    return task.non_actionable_reason ?? 'not_actionable';
  }
  if (isRhythmExecutionItem(task)) {
    return null;
  }
  return analyzeTaskActionability(task.title ?? task.name ?? '').reason;
}

function hasStrongExecutionSignal(task = {}, now = new Date()) {
  if (task.due_date || task.due_time) return true;
  if (task.preferred_time && task.preferred_time !== 'anytime') return true;
  if (importanceBoost(task.importance) >= 18) return true;
  if (isRhythmExecutionItem(task)) return true;
  const age = ageHours(task.created_at ?? task.updated_at, now);
  return Number.isFinite(age) && age >= 0 && age <= 6;
}

function dueScore(task = {}, now = new Date(), reasons = []) {
  const dueDate = normalizeDate(task.due_date);
  if (!dueDate) return 0;

  if (task.due_time && /^\d{1,2}:\d{2}/.test(String(task.due_time))) {
    const [hour, minute] = String(task.due_time).split(':').map(Number);
    if (Number.isFinite(hour) && Number.isFinite(minute)) {
      dueDate.setHours(hour, minute, 0, 0);
    }
  } else {
    dueDate.setHours(23, 59, 59, 999);
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dueDay = new Date(dueDate);
  dueDay.setHours(0, 0, 0, 0);
  const dayDelta = Math.round((dueDay.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));

  if (dueDate.getTime() < new Date(now).getTime()) {
    reasons.push('overdue');
    return 42;
  }
  if (dayDelta === 0) {
    reasons.push('due_today');
    return task.due_time ? 36 : 30;
  }
  if (dayDelta === 1) {
    reasons.push('due_tomorrow');
    return 14;
  }
  if (dayDelta > 7) {
    return -3;
  }
  return 5;
}

function importanceBoost(importance) {
  const normalized = normalizeImportance(importance);
  if (normalized === 'critical') return 30;
  if (normalized === 'a_lot' || normalized === 'high') return 18;
  if (normalized === 'kinda' || normalized === 'medium') return 8;
  return 0;
}

function sanitizeMomentumState(state = {}) {
  const now = new Date().toISOString();
  const merged = { ...DEFAULT_STATE, ...(state ?? {}) };
  return {
    momentum: clamp(Math.round(Number(merged.momentum ?? DEFAULT_MOMENTUM)), 0, 100),
    consecutiveCompletions: Math.max(0, Number(merged.consecutiveCompletions ?? 0) || 0),
    consecutiveSkips: Math.max(0, Number(merged.consecutiveSkips ?? 0) || 0),
    levelOneTasksShown: Math.max(0, Number(merged.levelOneTasksShown ?? 0) || 0),
    currentFloorLevel: clamp(Math.round(Number(merged.currentFloorLevel ?? 1) || 1), 1, 5),
    lastActiveAt: merged.lastActiveAt ?? null,
    updatedAt: merged.updatedAt ?? now,
  };
}

export function estimateDifficultyFromMinutes(estimatedMinutes) {
  const minutes = Number(estimatedMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes < 2) return 1;
  if (minutes <= 10) return 2;
  if (minutes <= 25) return 3;
  if (minutes <= 45) return 4;
  return 5;
}

export function normalizeDifficultyLevel(task = {}) {
  return (
    numericLevel(task.difficulty) ??
    numericLevel(task.difficulty_level) ??
    estimateDifficultyFromMinutes(task.estimated_minutes) ??
    2
  );
}

export async function getMomentumState() {
  try {
    const raw = await AsyncStorage.getItem(MOMENTUM_KEY);
    const state = sanitizeMomentumState(raw ? JSON.parse(raw) : DEFAULT_STATE);
    const lastActive = state.lastActiveAt ? new Date(state.lastActiveAt) : null;
    if (!lastActive || Number.isNaN(lastActive.getTime())) {
      return state;
    }

    const inactiveWindows = Math.floor((Date.now() - lastActive.getTime()) / (30 * 60 * 1000));
    if (inactiveWindows <= 0) {
      return state;
    }

    const decayed = sanitizeMomentumState({
      ...state,
      momentum: state.momentum - inactiveWindows * 2,
      lastActiveAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await AsyncStorage.setItem(MOMENTUM_KEY, JSON.stringify(decayed));
    trackEvent('execution_momentum_updated', {
      event_type: 'inactivity_30',
      momentum_bucket: getMomentumBucket(decayed.momentum),
    });
    return decayed;
  } catch (error) {
    if (__DEV__) {
      console.warn('[execution-engine] momentum read skipped:', error?.message ?? error);
    }
    return sanitizeMomentumState(DEFAULT_STATE);
  }
}

export async function saveMomentumState(state) {
  const nextState = sanitizeMomentumState({
    ...state,
    updatedAt: new Date().toISOString(),
  });
  await AsyncStorage.setItem(MOMENTUM_KEY, JSON.stringify(nextState));
  return nextState;
}

export async function resetMomentumForReentry() {
  const previous = await getMomentumState();
  return saveMomentumState({
    ...previous,
    momentum: DEFAULT_MOMENTUM,
    consecutiveCompletions: 0,
    consecutiveSkips: 0,
    levelOneTasksShown: 0,
    currentFloorLevel: 1,
    lastActiveAt: new Date().toISOString(),
  });
}

function updateFloorLevel(state, taskLevel) {
  let floor = state.currentFloorLevel;
  if (state.consecutiveCompletions >= 2 || state.momentum > 60) {
    floor = Math.min(5, floor + 1);
  }
  if (state.consecutiveSkips >= 2 || state.momentum < 30) {
    floor = Math.max(1, floor - 1);
  }
  if ((taskLevel === 1 || state.levelOneTasksShown >= 2) && state.levelOneTasksShown >= 2) {
    floor = Math.max(floor, 2);
  }
  return floor;
}

export async function applyMomentumEvent(event, task = {}) {
  const eventType = typeof event === 'string' ? event : event?.type ?? event?.event_type;
  const previous = await getMomentumState();
  const taskLevel = normalizeDifficultyLevel(task);
  let nextMomentum = previous.momentum;
  let consecutiveCompletions = previous.consecutiveCompletions;
  let consecutiveSkips = previous.consecutiveSkips;
  let levelOneTasksShown = previous.levelOneTasksShown;

  if (eventType === 'task_completed') {
    nextMomentum += COMPLETION_DELTAS[taskLevel] ?? COMPLETION_DELTAS[2];
    consecutiveCompletions += 1;
    consecutiveSkips = 0;
    if (taskLevel === 1) levelOneTasksShown += 1;
  } else if (eventType === 'task_skipped') {
    nextMomentum -= 5;
    consecutiveCompletions = 0;
    consecutiveSkips += 1;
  } else if (eventType === 'micro_step_completed') {
    nextMomentum += 3;
  } else if (eventType === 'abandoned_mid_task') {
    nextMomentum -= 10;
    consecutiveCompletions = 0;
  } else if (eventType === 'inactivity_30') {
    nextMomentum -= 2;
  } else if (eventType === 'reentry_after_drift') {
    nextMomentum = DEFAULT_MOMENTUM;
    consecutiveCompletions = 0;
    consecutiveSkips = 0;
    levelOneTasksShown = 0;
  }

  const interim = {
    ...previous,
    momentum: clamp(Math.round(nextMomentum), 0, 100),
    consecutiveCompletions,
    consecutiveSkips,
    levelOneTasksShown,
    currentFloorLevel: eventType === 'reentry_after_drift' ? 1 : previous.currentFloorLevel,
    lastActiveAt: new Date().toISOString(),
  };
  const nextState = await saveMomentumState({
    ...interim,
    currentFloorLevel: updateFloorLevel(interim, taskLevel),
  });

  trackEvent('execution_momentum_updated', {
    event_type: eventType,
    difficulty_level: taskLevel,
    momentum_bucket: getMomentumBucket(nextState.momentum),
    source: task?.source ?? task?.type ?? 'task',
    category: task?.category ?? null,
    has_due_date: Boolean(task?.due_date),
    preferred_time: task?.preferred_time ?? null,
  });

  if (eventType === 'task_completed') {
    trackEvent('execution_task_completed', {
      difficulty_level: taskLevel,
      momentum_bucket: getMomentumBucket(nextState.momentum),
      source: task?.source ?? task?.type ?? 'task',
      category: task?.category ?? null,
      has_due_date: Boolean(task?.due_date),
      preferred_time: task?.preferred_time ?? null,
    });
  } else if (eventType === 'task_skipped') {
    trackEvent('execution_task_skipped', {
      difficulty_level: taskLevel,
      momentum_bucket: getMomentumBucket(nextState.momentum),
      source: task?.source ?? task?.type ?? 'task',
      category: task?.category ?? null,
      has_due_date: Boolean(task?.due_date),
      preferred_time: task?.preferred_time ?? null,
    });
  }

  return nextState;
}

export function scoreTaskForExecution(task = {}, context = {}) {
  const reasons = [];
  if (isInactiveTask(task)) {
    return { task, score: Number.NEGATIVE_INFINITY, reasons: ['not_executable'] };
  }

  const now = context.now ? new Date(context.now) : new Date();
  const actionabilityReason = getActionabilityReason(task);
  if (actionabilityReason) {
    return { task, score: Number.NEGATIVE_INFINITY, reasons: ['needs_next_step', actionabilityReason] };
  }

  const momentumState = sanitizeMomentumState(context.momentumState ?? {});
  const level = normalizeDifficultyLevel(task);
  const floorLevel = momentumState.currentFloorLevel;
  const momentum = momentumState.momentum;
  const targetLevel = clamp(
    Math.round((floorLevel + (momentum >= 60 ? floorLevel + 1 : floorLevel)) / 2),
    1,
    5,
  );

  let score = 50;
  score += dueScore(task, now, reasons);
  score += importanceBoost(task.importance);

  const quickCaptureAge = task.source === 'quick_capture'
    ? ageHours(task.created_at ?? task.updated_at, now)
    : null;
  if (Number.isFinite(quickCaptureAge) && quickCaptureAge >= 0) {
    if (quickCaptureAge <= 2) {
      score += 8;
      reasons.push('fresh_quick_capture');
    } else if (quickCaptureAge <= 24) {
      score += 3;
      reasons.push('recent_quick_capture');
    }
  }

  if (preferredTimeMatches(task.preferred_time, now)) {
    score += 14;
    reasons.push('preferred_time_match');
  }

  const difficultyDistance = Math.abs(level - targetLevel);
  score += Math.max(0, 18 - difficultyDistance * 8);
  if (level < floorLevel) {
    score -= 16 + (floorLevel - level) * 6;
    reasons.push('below_floor');
  }

  if (level === 1 && !hasStrongExecutionSignal(task, now)) {
    score -= 10;
    reasons.push('easy_task_trap_guard');
  }

  if (isRhythmExecutionItem(task)) {
    const urgency = String(task.rhythm_urgency ?? 'medium').toLowerCase();
    const urgencyBoost = RHYTHM_URGENCY_BOOSTS[urgency] ?? RHYTHM_URGENCY_BOOSTS.medium;
    score += 12 + urgencyBoost;
    reasons.push('rhythm_due');
    reasons.push(`rhythm_${urgency}`);
  }

  const skipCount = Math.max(0, Number(task.skip_count ?? task.defer_count ?? 0) || 0);
  if (skipCount > 0) {
    score -= Math.min(18, skipCount * 4);
    reasons.push('skip_penalty');
  }

  if (task.category && context.behavioralProfile?.most_completed_category === task.category) {
    score += 4;
    reasons.push('profile_category_fit');
  }

  const profile = context.behavioralProfile ?? {};
  const categorySkipRate = Number(profile.category_skip_rates?.[task.category]);
  if (Number.isFinite(categorySkipRate)) {
    if (categorySkipRate <= 0.25) {
      score += 5;
      reasons.push('profile_low_skip_category');
    } else if (categorySkipRate >= 0.55 && momentum < 30) {
      score -= 8;
      reasons.push('profile_high_skip_category_low_momentum');
    }
  }

  if (arrayIncludesNumber(profile.peak_hours, currentHour(now))) {
    score += 5;
    reasons.push('profile_peak_hour');
  }
  if (strongestBucketMatches(profile, now)) {
    score += 4;
    reasons.push('profile_strongest_time_bucket');
  }

  return { task, score, reasons };
}

export function selectNextExecutableTask(tasks = [], context = {}) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return null;
  }

  const scored = tasks
    .map((task) => scoreTaskForExecution(task, context))
    .filter((entry) => Number.isFinite(entry.score))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(a.task?.created_at ?? 0).getTime() - new Date(b.task?.created_at ?? 0).getTime();
    });

  return scored[0]?.task ?? null;
}

export async function getExecutionEngineSummary() {
  const state = await getMomentumState();
  return {
    ...state,
    momentumBucket: getMomentumBucket(state.momentum),
    momentumLabel:
      state.momentum <= 29 ? 'Warming up' : state.momentum <= 59 ? 'Moving' : 'Locked in',
    currentTimeBucket: getTimeBucketForHour(new Date().getHours()),
  };
}

export function getMomentumLabel(momentum) {
  if (momentum <= 29) return 'Warming up';
  if (momentum <= 59) return 'Moving';
  return 'Locked in';
}

export function getExecutionMomentumBucket(momentum) {
  return getMomentumBucket(momentum);
}
