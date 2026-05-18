import { supabase } from './supabase';

const TIME_WINDOWS = {
  morning: { start: 5, end: 12, time: '08:00:00' },
  afternoon: { start: 12, end: 17, time: '14:00:00' },
  evening: { start: 17, end: 21, time: '19:00:00' },
  night: { start: 21, end: 24, time: '21:30:00' },
  anytime: { start: 0, end: 24, time: null },
};
const OPTIONAL_RHYTHM_COLUMNS = new Set([
  'scheduling_style',
  'target_frequency_count',
  'preferred_days',
  'preferred_dates',
  'fixed_days',
  'fixed_dates',
  'period_completion_count',
  'period_started_at',
]);

function requireUser(userId) {
  if (!userId) {
    throw new Error('Authenticated user_id is required.');
  }
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function normalizeFrequency(frequency) {
  return String(frequency ?? 'daily').toLowerCase();
}

function normalizeSchedulingStyle(style) {
  return String(style ?? 'fixed').toLowerCase();
}

function asNumberArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => Number(item))
    .filter((item) => Number.isFinite(item))
    .sort((a, b) => a - b);
}

function getPeriodStart(date, frequency) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);

  if (frequency === 'weekly') {
    const day = start.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    start.setDate(start.getDate() + diff);
  } else if (frequency === 'monthly') {
    start.setDate(1);
  } else if (frequency === 'yearly') {
    start.setMonth(0, 1);
  }

  return start;
}

function getPeriodEnd(date, frequency) {
  const end = getPeriodStart(date, frequency);

  if (frequency === 'weekly') {
    end.setDate(end.getDate() + 7);
  } else if (frequency === 'monthly') {
    end.setMonth(end.getMonth() + 1);
  } else if (frequency === 'yearly') {
    end.setFullYear(end.getFullYear() + 1);
  } else {
    end.setDate(end.getDate() + 1);
  }

  end.setMilliseconds(end.getMilliseconds() - 1);
  return end;
}

function toTimeValue(preferredTime) {
  if (!preferredTime || preferredTime === 'anytime') {
    return null;
  }
  return TIME_WINDOWS[preferredTime]?.time ?? preferredTime;
}

function normalizeNullablePayload(payload) {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined),
  );
}

function getMissingColumn(error) {
  const text = [
    error?.message,
    error?.details,
    error?.hint,
    error?.code,
  ]
    .filter(Boolean)
    .join(' ');
  const patterns = [
    /'([^']+)'\s+column/i,
    /column\s+"([^"]+)"/i,
    /column\s+([a-zA-Z0-9_]+)\s+/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

function isMissingOptionalColumn(error) {
  const column = getMissingColumn(error);
  return column && OPTIONAL_RHYTHM_COLUMNS.has(column);
}

function withoutColumn(payload, column) {
  const next = { ...payload };
  delete next[column];
  return next;
}

async function runWithOptionalColumnRetries(initialPayload, execute) {
  let payload = initialPayload;

  for (let attempt = 0; attempt <= OPTIONAL_RHYTHM_COLUMNS.size; attempt += 1) {
    const { data, error } = await execute(payload);

    if (!isMissingOptionalColumn(error)) {
      return { data, error, payload };
    }

    const missingColumn = getMissingColumn(error);
    payload = withoutColumn(payload, missingColumn);
  }

  return execute(payload);
}

function getPreferredTimeKey(preferredTime) {
  if (!preferredTime) {
    return 'anytime';
  }

  const value = String(preferredTime).toLowerCase();
  const match = Object.entries(TIME_WINDOWS).find(([, window]) => window.time === value);
  return match?.[0] ?? value;
}

function setTimeFromPreferred(date, preferredTime) {
  const next = new Date(date);
  const time = toTimeValue(preferredTime);
  if (!time) {
    next.setHours(9, 0, 0, 0);
    return next;
  }

  const [hours, minutes] = time.split(':').map((part) => Number.parseInt(part, 10));
  next.setHours(Number.isNaN(hours) ? 9 : hours, Number.isNaN(minutes) ? 0 : minutes, 0, 0);
  return next;
}

function nextWeeklyDue(fromDate, scheduledDay) {
  const next = new Date(fromDate);
  const targetDay = Number.isInteger(scheduledDay) ? scheduledDay : next.getDay();
  const daysUntil = (targetDay - next.getDay() + 7) % 7 || 7;
  return addDays(next, daysUntil);
}

function nextFixedWeeklyDue(fromDate, days) {
  const fixedDays = asNumberArray(days);
  if (fixedDays.length === 0) {
    return nextWeeklyDue(fromDate, null);
  }

  const candidates = fixedDays.map((day) => {
    const next = new Date(fromDate);
    const daysUntil = (day - next.getDay() + 7) % 7 || 7;
    return addDays(next, daysUntil);
  });

  return candidates.sort((a, b) => a.getTime() - b.getTime())[0];
}

function nextMonthlyDue(fromDate, monthDay) {
  const next = new Date(fromDate);
  const day = Math.min(31, Math.max(1, Number(monthDay) || next.getDate()));
  next.setMonth(next.getMonth() + 1, 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

function nextFixedMonthlyDue(fromDate, dates) {
  const fixedDates = asNumberArray(dates);
  if (fixedDates.length === 0) {
    return nextMonthlyDue(fromDate, null);
  }

  const candidates = fixedDates.map((date) => {
    const next = new Date(fromDate);
    const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    const target = Math.min(Math.max(1, date), lastDay);
    next.setDate(target);
    if (next <= fromDate) {
      next.setMonth(next.getMonth() + 1, 1);
      const nextLastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
      next.setDate(Math.min(Math.max(1, date), nextLastDay));
    }
    return next;
  });

  return candidates.sort((a, b) => a.getTime() - b.getTime())[0];
}

function nextYearlyDue(fromDate, scheduledMonth, monthDay) {
  const next = new Date(fromDate);
  const month = Math.min(12, Math.max(1, Number(scheduledMonth) || next.getMonth() + 1)) - 1;
  const day = Math.min(31, Math.max(1, Number(monthDay) || next.getDate()));
  next.setFullYear(next.getFullYear() + 1, month, 1);
  const lastDay = new Date(next.getFullYear(), month + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

function nextCustomDue(fromDate, every, unit) {
  const amount = Math.max(1, Number(every) || 1);
  const next = new Date(fromDate);

  if (unit === 'weeks') {
    return addDays(next, amount * 7);
  }
  if (unit === 'months') {
    next.setMonth(next.getMonth() + amount);
    return next;
  }
  return addDays(next, amount);
}

export function calculateNextDue(rhythm, lastCompleted = null) {
  const base = lastCompleted ? new Date(lastCompleted) : new Date();
  const frequency = normalizeFrequency(rhythm?.frequency);
  const schedulingStyle = normalizeSchedulingStyle(rhythm?.scheduling_style);
  let next;

  if (schedulingStyle !== 'fixed' && frequency !== 'custom') {
    next = getPeriodEnd(base, frequency);
  } else if (frequency === 'weekly') {
    next = nextFixedWeeklyDue(base, rhythm?.fixed_days ?? [rhythm?.scheduled_day]);
  } else if (frequency === 'monthly') {
    next = nextFixedMonthlyDue(base, rhythm?.fixed_dates ?? [rhythm?.scheduled_month_day]);
  } else if (frequency === 'yearly') {
    next = nextYearlyDue(base, rhythm?.scheduled_month, rhythm?.scheduled_month_day);
  } else if (frequency === 'custom') {
    next = nextCustomDue(base, rhythm?.custom_every, rhythm?.custom_unit);
  } else {
    next = addDays(base, 1);
  }

  return setTimeFromPreferred(next, rhythm?.preferred_time).toISOString();
}

function getCompletionState(rhythm, now = new Date()) {
  const frequency = normalizeFrequency(rhythm?.frequency);
  const periodStart = getPeriodStart(now, frequency);
  const savedStart = rhythm?.period_started_at ? new Date(rhythm.period_started_at) : null;
  const samePeriod =
    savedStart &&
    getPeriodStart(savedStart, frequency).getTime() === periodStart.getTime();

  return {
    count: samePeriod ? rhythm?.period_completion_count ?? 0 : 0,
    periodStart,
    periodEnd: getPeriodEnd(now, frequency),
  };
}

export async function getRhythms(userId) {
  requireUser(userId);

  const { data, error } = await supabase
    .from('rhythms')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('next_due_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });

  if (error) {
    throw error;
  }

  return data ?? [];
}

export async function getDueRhythms(userId) {
  requireUser(userId);

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('rhythms')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .lte('next_due_at', now)
    .order('next_due_at', { ascending: true });

  if (error) {
    throw error;
  }

  return data ?? [];
}

export async function createRhythm(userId, rhythmData) {
  requireUser(userId);

  const payload = normalizeNullablePayload({
    ...rhythmData,
    user_id: userId,
    status: 'active',
    scheduling_style: rhythmData.scheduling_style ?? 'fixed',
    target_frequency_count: rhythmData.target_frequency_count ?? 1,
    preferred_time: toTimeValue(rhythmData.preferred_time),
  });
  payload.period_started_at =
    rhythmData.period_started_at ?? getPeriodStart(new Date(), payload.frequency).toISOString();
  payload.period_completion_count = rhythmData.period_completion_count ?? 0;
  payload.next_due_at = rhythmData.next_due_at ?? calculateNextDue(payload, new Date());

  const { data, error } = await runWithOptionalColumnRetries(
    payload,
    (nextPayload) => supabase.from('rhythms').insert(nextPayload).select('*').single(),
  );

  if (error) {
    throw error;
  }

  return data;
}

export async function updateRhythm(rhythmId, userId, updates) {
  requireUser(userId);

  const payload = normalizeNullablePayload({ ...updates });
  if (Object.prototype.hasOwnProperty.call(payload, 'preferred_time')) {
    payload.preferred_time = toTimeValue(payload.preferred_time);
  }

  const shouldRecalculateDue = [
    'frequency',
    'scheduling_style',
    'target_frequency_count',
    'fixed_days',
    'fixed_dates',
    'scheduled_day',
    'scheduled_month',
    'scheduled_month_day',
    'custom_every',
    'custom_unit',
    'preferred_time',
  ].some((key) => Object.prototype.hasOwnProperty.call(payload, key));

  if (shouldRecalculateDue && !Object.prototype.hasOwnProperty.call(payload, 'next_due_at')) {
    const { data: current, error: fetchError } = await supabase
      .from('rhythms')
      .select('*')
      .eq('id', rhythmId)
      .eq('user_id', userId)
      .single();

    if (fetchError) {
      throw fetchError;
    }

    payload.next_due_at = calculateNextDue({ ...current, ...payload }, new Date());
  }

  const { data, error } = await runWithOptionalColumnRetries(
    payload,
    (nextPayload) =>
      supabase
      .from('rhythms')
      .update(nextPayload)
      .eq('id', rhythmId)
      .eq('user_id', userId)
      .select('*')
      .single(),
  );

  if (error) {
    throw error;
  }

  return data;
}

export async function archiveRhythm(rhythmId, userId) {
  requireUser(userId);

  return updateRhythm(rhythmId, userId, {
    status: 'archived',
  });
}

export async function completeRhythm(rhythmId, userId) {
  requireUser(userId);

  const { data: rhythm, error: fetchError } = await supabase
    .from('rhythms')
    .select('*')
    .eq('id', rhythmId)
    .eq('user_id', userId)
    .single();

  if (fetchError) {
    throw fetchError;
  }

  const now = new Date().toISOString();
  const schedulingStyle = normalizeSchedulingStyle(rhythm.scheduling_style);
  const completionState = getCompletionState(rhythm, new Date(now));
  const periodCompletionCount = completionState.count + 1;
  const targetCount = Math.max(1, Number(rhythm.target_frequency_count) || 1);
  const targetMet = schedulingStyle !== 'fixed' && periodCompletionCount >= targetCount;
  const currentStreak = (rhythm.current_streak ?? 0) + 1;
  const longestStreak = Math.max(rhythm.longest_streak ?? 0, currentStreak);
  const completionRate =
    typeof rhythm.completion_rate === 'number'
      ? Math.min(1, rhythm.completion_rate * 0.9 + 0.1)
      : 1;

  return updateRhythm(rhythmId, userId, {
    current_streak: currentStreak,
    longest_streak: longestStreak,
    completion_rate: completionRate,
    period_completion_count: periodCompletionCount,
    period_started_at: completionState.periodStart.toISOString(),
    last_completed_at: now,
    next_due_at: targetMet
      ? calculateNextDue(
          { ...rhythm, period_completion_count: 0 },
          addDays(completionState.periodEnd, 1),
        )
      : calculateNextDue(rhythm, now),
  });
}

export async function handleMissedRhythm(rhythm, userId) {
  requireUser(userId);

  return updateRhythm(rhythm.id, userId, {
    current_streak: 0,
    next_due_at: calculateNextDue(rhythm, rhythm.next_due_at ?? new Date()),
  });
}

export function shouldSurfaceRhythm(rhythm, currentHour = new Date().getHours()) {
  if (!rhythm?.auto_surface) {
    return false;
  }

  const schedulingStyle = normalizeSchedulingStyle(rhythm.scheduling_style);
  const frequency = normalizeFrequency(rhythm.frequency);
  const completionState = getCompletionState(rhythm);
  const targetCount = Math.max(1, Number(rhythm.target_frequency_count) || 1);
  const targetReached = schedulingStyle !== 'fixed' && completionState.count >= targetCount;

  if (targetReached) return false;

  const nextDueAt = rhythm.next_due_at ? new Date(rhythm.next_due_at).getTime() : 0;
  const isDue = nextDueAt <= Date.now();

  if (schedulingStyle === 'fixed' && !isDue) {
    return false;
  }

  const preferredKey = getPreferredTimeKey(rhythm.preferred_time);
  const window = TIME_WINDOWS[preferredKey] ?? TIME_WINDOWS.anytime;
  const inPreferredTime = currentHour >= window.start && currentHour < window.end;

  if (schedulingStyle === 'flexible_with_preferred_days') {
    const today = new Date().getDay();
    const date = new Date().getDate();
    const preferredDays = asNumberArray(rhythm.preferred_days);
    const preferredDates = asNumberArray(rhythm.preferred_dates);
    const preferredMatch =
      (frequency === 'weekly' && preferredDays.includes(today)) ||
      (frequency === 'monthly' && preferredDates.includes(date));

    return isDue || (inPreferredTime && preferredMatch);
  }

  return isDue || inPreferredTime;
}

export function getUrgencyLevel(rhythm, hour = new Date().getHours()) {
  if (!rhythm?.next_due_at) {
    return 'low';
  }

  const schedulingStyle = normalizeSchedulingStyle(rhythm.scheduling_style);
  if (schedulingStyle !== 'fixed') {
    const frequency = normalizeFrequency(rhythm.frequency);
    const completionState = getCompletionState(rhythm);
    const targetCount = Math.max(1, Number(rhythm.target_frequency_count) || 1);
    if (completionState.count >= targetCount) return 'low';

    const periodLength = completionState.periodEnd.getTime() - completionState.periodStart.getTime();
    const elapsed = Date.now() - completionState.periodStart.getTime();
    const progress = periodLength > 0 ? elapsed / periodLength : 0;
    const remaining = targetCount - completionState.count;

    if (progress >= 0.95 && remaining > 0) return 'critical';
    if (progress >= 0.8 && remaining > 0) return 'high';
    if (progress >= 0.55 && frequency !== 'daily') return 'medium';
  }

  const dueAt = new Date(rhythm.next_due_at).getTime();
  const hoursOverdue = (Date.now() - dueAt) / (1000 * 60 * 60);
  if (hoursOverdue >= 48) return 'critical';
  if (hoursOverdue >= 24) return 'high';
  if (hoursOverdue >= 4) return 'medium';
  if (shouldSurfaceRhythm(rhythm, hour)) return 'medium';
  return 'low';
}

export function getPreferredTimeLabel(preferredTime) {
  const key = getPreferredTimeKey(preferredTime);
  return key.charAt(0).toUpperCase() + key.slice(1);
}
