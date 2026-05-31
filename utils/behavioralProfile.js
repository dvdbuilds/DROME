import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';

import { trackEvent } from './analytics';
import { getLocalBehavioralEvents } from './behavioralEvents';
import { getMomentumState } from './executionEngine';
import { getFlowStateStats } from './flowState';
import { getLocalItems, LOCAL_COLLECTIONS, materializeLocalItem } from './localStore';
import { supabase } from './supabase';
import { restoreRecentWorkPeriods } from './workPeriods';

const CACHE_PREFIX = 'drome_behavioral_profile';
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const PROFILE_FIELDS = `
  user_id,
  peak_hours,
  peak_days,
  avg_work_period_minutes,
  category_skip_rates,
  avg_skips_before_completion,
  breakdown_request_rate,
  preferred_step_count,
  avg_days_between_work_periods,
  reentry_success_rate,
  notification_tap_rate,
  best_notification_hour,
  momentum_avg,
  completed_task_count,
  skipped_task_count,
  flow_state_count,
  rhythm_completion_count,
  last_computed_at,
  created_at,
  updated_at
`;

function cacheKey(userId) {
  return `${CACHE_PREFIX}_${userId}`;
}

function safeNumber(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function average(values = []) {
  const numbers = values.map((value) => Number(value)).filter((value) => Number.isFinite(value));
  if (numbers.length === 0) return null;
  return Math.round((numbers.reduce((sum, value) => sum + value, 0) / numbers.length) * 10) / 10;
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function incrementCounter(counter, key, amount = 1) {
  if (key === null || key === undefined || key === '') return;
  const normalized = String(key);
  counter[normalized] = (counter[normalized] ?? 0) + amount;
}

function topKeys(counter, limit, mapper = (value) => value) {
  return Object.entries(counter)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key]) => mapper(key));
}

function taskStatus(task = {}) {
  return String(task.status ?? '').trim().toLowerCase();
}

function isCompletedTask(task = {}) {
  return ['completed', 'complete', 'done'].includes(taskStatus(task)) || Boolean(task.completed_at);
}

function taskSkipCount(task = {}) {
  return Math.max(0, safeNumber(task.skip_count ?? task.defer_count ?? task.skips, 0) ?? 0);
}

function relevantTaskDate(task = {}) {
  return (
    parseDate(task.completed_at) ??
    (isCompletedTask(task) ? parseDate(task.updated_at ?? task.created_at) : null)
  );
}

function eventDate(event = {}) {
  return parseDate(event.created_at ?? event.timestamp);
}

function eventType(event = {}) {
  return String(event.event_type ?? event.eventType ?? '').trim().toLowerCase();
}

function getHourFromEvent(event = {}) {
  const explicit = safeNumber(event.hour_of_day);
  if (explicit !== null) return Math.max(0, Math.min(23, Math.round(explicit)));
  return eventDate(event)?.getHours() ?? null;
}

function getDayFromEvent(event = {}) {
  const explicit = safeNumber(event.day_of_week);
  if (explicit !== null) return DAY_NAMES[Math.max(0, Math.min(6, Math.round(explicit)))] ?? null;
  const date = eventDate(event);
  return date ? DAY_NAMES[date.getDay()] : null;
}

function categorySkipRates(tasks = []) {
  const buckets = {};
  tasks.forEach((task) => {
    const category = task.category ?? (task.type === 'rhythm_instance' ? 'rhythm' : null);
    if (!category) return;
    const skipped = taskSkipCount(task) > 0 || taskStatus(task) === 'skipped';
    const attempted = skipped || isCompletedTask(task);
    if (!attempted) return;
    buckets[category] = buckets[category] ?? { skipped: 0, total: 0 };
    buckets[category].total += 1;
    if (skipped) buckets[category].skipped += 1;
  });

  return Object.fromEntries(
    Object.entries(buckets).map(([category, value]) => [
      category,
      value.total > 0 ? Math.round((value.skipped / value.total) * 100) / 100 : 0,
    ]),
  );
}

function completedTaskCountBucket(count) {
  const value = Number(count ?? 0);
  if (value <= 0) return '0';
  if (value === 1) return '1';
  if (value <= 5) return '2_5';
  if (value <= 20) return '6_20';
  return '20_plus';
}

function skippedTaskCountBucket(count) {
  const value = Number(count ?? 0);
  if (value <= 0) return '0';
  if (value === 1) return '1';
  if (value <= 5) return '2_5';
  if (value <= 20) return '6_20';
  return '20_plus';
}

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

async function readCachedProfile(userId) {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(userId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeCachedProfile(profile) {
  if (!profile?.user_id) return;
  await AsyncStorage.setItem(cacheKey(profile.user_id), JSON.stringify(profile));
}

async function getRemoteBehavioralEvents(userId) {
  if (!userId || !(await isOnline())) return [];
  try {
    const { data, error } = await supabase
      .from('behavioral_events')
      .select('event_type, hour_of_day, day_of_week, momentum_at_event, work_period_duration_minutes, difficulty_level, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    return data ?? [];
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-profile] remote events skipped:', error?.message ?? error);
    }
    return [];
  }
}

async function getRemoteFlowStates(userId) {
  if (!userId || !(await isOnline())) return [];
  try {
    const { data, error } = await supabase
      .from('flow_states')
      .select('started_at, ended_at, duration_minutes, ended_reason')
      .eq('user_id', userId)
      .order('started_at', { ascending: false })
      .limit(200);
    if (error) throw error;
    return data ?? [];
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-profile] flow states skipped:', error?.message ?? error);
    }
    return [];
  }
}

export async function getLocalBehavioralInputs(userId) {
  if (!userId) {
    return {
      tasks: [],
      rhythms: [],
      events: [],
      workPeriods: [],
      flowStates: [],
      flowStateStats: null,
      momentumState: null,
    };
  }

  const [taskRecords, rhythmRecords, localEvents, remoteEvents, workPeriods, flowStates, flowStateStats, momentumState] =
    await Promise.all([
      getLocalItems(LOCAL_COLLECTIONS.tasks, userId, { includeDeleted: true }).catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.rhythms, userId, { includeDeleted: true }).catch(() => []),
      getLocalBehavioralEvents(userId).catch(() => []),
      getRemoteBehavioralEvents(userId),
      restoreRecentWorkPeriods(userId).catch(() => []),
      getRemoteFlowStates(userId),
      getFlowStateStats(userId).catch(() => null),
      getMomentumState().catch(() => null),
    ]);

  return {
    tasks: taskRecords.map(materializeLocalItem).filter(Boolean),
    rhythms: rhythmRecords.map(materializeLocalItem).filter(Boolean),
    events: [...localEvents.filter((event) => event?.user_id === userId), ...remoteEvents],
    workPeriods: workPeriods.filter(Boolean),
    flowStates,
    flowStateStats,
    momentumState,
  };
}

export function computeBehavioralProfile(inputs = {}) {
  const tasks = Array.isArray(inputs.tasks) ? inputs.tasks : [];
  const events = Array.isArray(inputs.events) ? inputs.events : [];
  const workPeriods = Array.isArray(inputs.workPeriods) ? inputs.workPeriods : [];
  const flowStates = Array.isArray(inputs.flowStates) ? inputs.flowStates : [];
  const now = new Date().toISOString();

  const completedTasks = tasks.filter(isCompletedTask);
  const skippedTasks = tasks.filter((task) => taskSkipCount(task) > 0 || taskStatus(task) === 'skipped');
  const completedRhythmEvents = events.filter((event) => eventType(event) === 'rhythm_completed');
  const completedTaskEvents = events.filter((event) => eventType(event) === 'task_completed');
  const breakdownEvents = events.filter((event) => eventType(event).includes('breakdown'));
  const notificationSentEvents = events.filter((event) => eventType(event) === 'notification_sent');
  const notificationTappedEvents = events.filter((event) => eventType(event) === 'notification_tapped');

  const hourCounts = {};
  const dayCounts = {};
  completedTasks.forEach((task) => {
    const date = relevantTaskDate(task);
    if (!date) return;
    incrementCounter(hourCounts, date.getHours());
    incrementCounter(dayCounts, DAY_NAMES[date.getDay()]);
  });
  [...completedTaskEvents, ...completedRhythmEvents].forEach((event) => {
    incrementCounter(hourCounts, getHourFromEvent(event));
    incrementCounter(dayCounts, getDayFromEvent(event));
  });
  flowStates.forEach((flow) => {
    const date = parseDate(flow.started_at);
    if (!date) return;
    incrementCounter(hourCounts, date.getHours());
    incrementCounter(dayCounts, DAY_NAMES[date.getDay()]);
  });

  const periodDurations = [
    ...workPeriods.map((period) => safeNumber(period.duration_minutes)),
    ...events.map((event) => safeNumber(event.work_period_duration_minutes)),
  ].filter((value) => value !== null && value > 0);
  const periodDates = workPeriods
    .map((period) => parseDate(period.started_at))
    .filter(Boolean)
    .sort((a, b) => a.getTime() - b.getTime());
  const dayGaps = [];
  for (let index = 1; index < periodDates.length; index += 1) {
    const gap = (periodDates[index].getTime() - periodDates[index - 1].getTime()) / (24 * 60 * 60 * 1000);
    if (Number.isFinite(gap) && gap >= 0) {
      dayGaps.push(gap);
    }
  }

  const notificationTapHours = {};
  notificationTappedEvents.forEach((event) => incrementCounter(notificationTapHours, getHourFromEvent(event)));
  const totalTaskInteractions =
    completedTaskEvents.length + skippedTasks.length + breakdownEvents.length + completedTasks.length;
  const momentumValues = [
    ...events.map((event) => safeNumber(event.momentum_at_event)).filter((value) => value !== null),
    ...workPeriods.flatMap((period) => [period.momentum_start, period.momentum_peak, period.momentum_end])
      .map((value) => safeNumber(value))
      .filter((value) => value !== null),
    safeNumber(inputs.momentumState?.momentum),
  ].filter((value) => value !== null);

  const flowStateCount =
    flowStates.length > 0 ? flowStates.length : Number(inputs.flowStateStats?.flow_state_count_7d ?? 0);
  const rhythmCompletionCount =
    completedRhythmEvents.length +
    workPeriods.reduce((sum, period) => sum + Number(period.rhythm_completed_count ?? 0), 0);

  return {
    peak_hours: topKeys(hourCounts, 3, (value) => Number(value)),
    peak_days: topKeys(dayCounts, 3),
    avg_work_period_minutes: average(periodDurations),
    category_skip_rates: categorySkipRates(tasks),
    avg_skips_before_completion: average(completedTasks.map(taskSkipCount)),
    breakdown_request_rate:
      totalTaskInteractions > 0
        ? Math.round((breakdownEvents.length / totalTaskInteractions) * 100) / 100
        : null,
    preferred_step_count: null,
    avg_days_between_work_periods: average(dayGaps),
    reentry_success_rate: null,
    notification_tap_rate:
      notificationSentEvents.length > 0
        ? Math.round((notificationTappedEvents.length / notificationSentEvents.length) * 100) / 100
        : null,
    best_notification_hour: topKeys(notificationTapHours, 1, (value) => Number(value))[0] ?? null,
    momentum_avg: average(momentumValues),
    completed_task_count: completedTasks.length,
    skipped_task_count: skippedTasks.length,
    flow_state_count: flowStateCount,
    rhythm_completion_count: rhythmCompletionCount,
    last_computed_at: now,
    updated_at: now,
  };
}

export async function getBehavioralProfile(userId) {
  if (!userId) return null;
  const cached = await readCachedProfile(userId);
  if (!(await isOnline())) return cached;

  try {
    const { data, error } = await supabase
      .from('behavioral_profiles')
      .select(PROFILE_FIELDS)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    const profile = data ?? cached;
    if (data) await writeCachedProfile(data);
    return profile;
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-profile] fetch skipped:', error?.message ?? error);
    }
    return cached;
  }
}

export async function saveBehavioralProfile(profile) {
  if (!profile?.user_id) {
    return { ok: false, reason: 'missing_user' };
  }

  const payload = {
    ...profile,
    updated_at: profile.updated_at ?? new Date().toISOString(),
  };
  await writeCachedProfile(payload);

  if (!(await isOnline())) {
    return { ok: false, reason: 'offline', profile: payload };
  }

  try {
    const { data, error } = await supabase
      .from('behavioral_profiles')
      .upsert(payload, { onConflict: 'user_id' })
      .select(PROFILE_FIELDS)
      .single();
    if (error) throw error;
    const saved = data ?? payload;
    await writeCachedProfile(saved);
    return { ok: true, profile: saved };
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-profile] save skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'save_failed', profile: payload };
  }
}

export async function refreshBehavioralProfile(userId) {
  if (!userId) return { ok: false, reason: 'missing_user' };
  try {
    const inputs = await getLocalBehavioralInputs(userId);
    const computed = computeBehavioralProfile(inputs);
    const profile = { user_id: userId, ...computed };
    const result = await saveBehavioralProfile(profile);
    trackEvent('behavioral_profile_refreshed', {
      completed_task_count_bucket: completedTaskCountBucket(profile.completed_task_count),
      skipped_task_count_bucket: skippedTaskCountBucket(profile.skipped_task_count),
      has_peak_hours: Array.isArray(profile.peak_hours) && profile.peak_hours.length > 0,
    });
    return { ...result, profile };
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-profile] refresh failed:', error?.message ?? error);
    }
    trackEvent('behavioral_profile_refresh_failed', {
      completed_task_count_bucket: 'unknown',
      skipped_task_count_bucket: 'unknown',
      has_peak_hours: false,
    });
    return { ok: false, reason: 'refresh_failed' };
  }
}

export async function refreshBehavioralProfileIfStale(userId, maxAgeHours = 24) {
  if (!userId) return { ok: false, reason: 'missing_user' };
  const current = await getBehavioralProfile(userId);
  const lastComputed = parseDate(current?.last_computed_at);
  if (lastComputed && Date.now() - lastComputed.getTime() < maxAgeHours * 60 * 60 * 1000) {
    return { ok: true, profile: current, skipped: true };
  }
  return refreshBehavioralProfile(userId);
}

export function getBehavioralProfileSummary(profile) {
  const peakHours = Array.isArray(profile?.peak_hours) ? profile.peak_hours.map(Number).filter(Number.isFinite) : [];
  const firstPeakHour = peakHours[0];
  let strongestTimeBucket = null;
  if (Number.isFinite(firstPeakHour)) {
    if (firstPeakHour >= 5 && firstPeakHour <= 11) strongestTimeBucket = 'morning';
    else if (firstPeakHour >= 12 && firstPeakHour <= 16) strongestTimeBucket = 'afternoon';
    else if (firstPeakHour >= 17 && firstPeakHour <= 20) strongestTimeBucket = 'evening';
    else strongestTimeBucket = 'night';
  }
  const completedSignals =
    Number(profile?.completed_task_count ?? 0) +
    Number(profile?.flow_state_count ?? 0) +
    Number(profile?.rhythm_completion_count ?? 0);

  if (!profile) {
    return {
      peak_hours: [],
      peak_days: [],
      category_skip_rates: {},
      avg_skips_before_completion: null,
      preferred_step_count: null,
      best_notification_hour: null,
      momentum_avg: null,
      strongest_time_bucket: null,
      has_enough_data: false,
    };
  }

  return {
    peak_hours: peakHours,
    peak_days: Array.isArray(profile.peak_days) ? profile.peak_days : [],
    category_skip_rates: profile.category_skip_rates ?? {},
    avg_skips_before_completion: safeNumber(profile.avg_skips_before_completion),
    preferred_step_count: safeNumber(profile.preferred_step_count),
    best_notification_hour: safeNumber(profile.best_notification_hour),
    momentum_avg: safeNumber(profile.momentum_avg),
    strongest_time_bucket: strongestTimeBucket,
    has_enough_data: completedSignals >= 5,
  };
}

export function getBehavioralProfileInsight(profile) {
  const summary = getBehavioralProfileSummary(profile);
  const hour = Number(summary.peak_hours[0]);
  if (!Number.isFinite(hour)) return null;
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return `You tend to show up most around ${displayHour} ${suffix}.`;
}

function displayHour(hour) {
  const number = Number(hour);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.max(0, Math.min(23, Math.round(number)));
  const suffix = rounded >= 12 ? 'PM' : 'AM';
  const display = rounded % 12 === 0 ? 12 : rounded % 12;
  return `${display} ${suffix}`;
}

function displayHourWindow(hour) {
  const number = Number(hour);
  if (!Number.isFinite(number)) return null;
  const start = Math.max(0, Math.min(23, Math.round(number)));
  const end = (start + 2) % 24;
  return `${displayHour(start)}-${displayHour(end)}`;
}

function countEventsSince(events = [], eventTypes = [], days = 7) {
  const supported = new Set(eventTypes);
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  return events.filter((event) => {
    const type = String(event?.event_type ?? event?.eventType ?? '').trim();
    if (!supported.has(type)) return false;
    const createdAt = new Date(event?.created_at ?? event?.timestamp ?? 0).getTime();
    return Number.isFinite(createdAt) && createdAt >= since;
  }).length;
}

function momentumCopy(momentum) {
  const value = Number(momentum);
  if (!Number.isFinite(value)) return null;
  if (value <= 29) return 'Small starts are the right move right now.';
  if (value <= 59) return 'You are building a steady work window.';
  return 'You have been finding your way back into lock-in.';
}

export function getBehavioralInsightCards({ profile, recentWork, events = [] } = {}) {
  const summary = getBehavioralProfileSummary(profile);
  const cards = [];
  const totalRecentActions =
    Number(recentWork?.task_completed_count ?? 0) + Number(recentWork?.rhythm_completed_count ?? 0);
  const reentryCount = countEventsSince(events, ['reentry_viewed', 'reentry_start_small_tapped']);

  const peakHour = summary.peak_hours[0];
  const peakWindow = displayHourWindow(peakHour);
  if (peakWindow) {
    cards.push({
      label: 'Strongest window',
      value: peakWindow,
      copy: `You moved most often around ${displayHour(peakHour)}.`,
    });
  }

  if (totalRecentActions > 0) {
    cards.push({
      label: 'Recent motion',
      value: `${totalRecentActions}`,
      copy: totalRecentActions === 1 ? 'One small start this week.' : 'Small starts are adding up.',
    });
  }

  const rhythmCount = Number(recentWork?.rhythm_completed_count ?? 0);
  if (rhythmCount > 0) {
    cards.push({
      label: 'Rhythm return',
      value: `${rhythmCount}`,
      copy: rhythmCount === 1
        ? 'You returned to a rhythm this week.'
        : 'Your rhythm is becoming easier to return to.',
    });
  }

  if (reentryCount > 0) {
    cards.push({
      label: 'Restarts',
      value: `${reentryCount}`,
      copy: `You restarted ${reentryCount} ${reentryCount === 1 ? 'time' : 'times'} this week. That counts.`,
    });
  }

  const reminderHour = displayHour(summary.best_notification_hour);
  if (reminderHour) {
    cards.push({
      label: 'Reminder window',
      value: reminderHour,
      copy: 'This looks like a useful time for reminders.',
    });
  }

  const momentum = momentumCopy(summary.momentum_avg);
  if (momentum) {
    cards.push({
      label: 'Momentum',
      value: summary.momentum_avg <= 29 ? 'Warming up' : summary.momentum_avg <= 59 ? 'Moving' : 'Locked in',
      copy: momentum,
    });
  }

  if (cards.length === 0) {
    return [
      {
        label: 'Learning',
        value: 'Soon',
        copy: 'DROME will learn your rhythm as you use it.',
      },
    ];
  }

  return cards.slice(0, 4);
}
