import { supabase } from './supabase';
import {
  LOCAL_COLLECTIONS,
  enqueueSyncOperation,
  findLocalItem,
  getLocalItems,
  materializeLocalItem,
  saveLocalItem,
  softDeleteLocalItem,
  updateLocalItem,
} from './localStore';
import { dedupeRhythmsById } from './dedupe';
import { cancelNotificationsByPrefix } from './notifications';
import { cancelSmartReminderForItem } from './smartReminders';
import { processSyncQueue } from './sync';
import { TIME_WINDOWS, isWithinPreferredTime } from './timeWindows';

const DEFAULT_WINDOW_TIMES = {
  morning: '08:00:00',
  afternoon: '14:00:00',
  evening: '19:00:00',
  night: '21:30:00',
};
const WINDOW_START_TIMES = {
  morning: '05:00:00',
  afternoon: '12:00:00',
  evening: '17:00:00',
  night: '21:00:00',
};
const WINDOW_END_TIMES = {
  morning: '11:59:59',
  afternoon: '16:59:59',
  evening: '20:59:59',
  night: '04:59:59',
};
const completingRhythms = new Set();

function reminderIdsForRhythm(rhythmOrId, fallbackId = null) {
  const ids = [
    typeof rhythmOrId === 'string' ? rhythmOrId : null,
    rhythmOrId?.id,
    rhythmOrId?.remote_id,
    rhythmOrId?.local_id,
    rhythmOrId?.data?.id,
    rhythmOrId?.data?.local_id,
    fallbackId,
  ].filter(Boolean);
  return [...new Set(ids.map(String))];
}

function cancelRhythmReminders(rhythmOrId, fallbackId = null) {
  const ids = reminderIdsForRhythm(rhythmOrId, fallbackId);
  if (ids.length === 0) return;
  void Promise.all(
    ids.flatMap((id) => [
      cancelNotificationsByPrefix(`rhythm:${id}`),
      cancelSmartReminderForItem(id, { clearHistory: true }),
    ]),
  ).catch((error) => {
    if (__DEV__) {
      console.warn('[rhythms] reminder cleanup skipped:', error?.message ?? error);
    }
  });
}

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

function parseTimeParts(value) {
  if (!value) {
    return null;
  }

  const [hourPart, minutePart = '0'] = String(value).split(':');
  const hours = Number.parseInt(hourPart, 10);
  const minutes = Number.parseInt(minutePart, 10);
  if (!Number.isFinite(hours) || hours < 0 || hours > 23) {
    return null;
  }

  return {
    hours,
    minutes: Number.isFinite(minutes) ? Math.min(59, Math.max(0, minutes)) : 0,
  };
}

function setClockTime(date, value, fallback = '09:00:00') {
  const next = new Date(date);
  const parts = parseTimeParts(value) ?? parseTimeParts(fallback);
  next.setHours(parts?.hours ?? 9, parts?.minutes ?? 0, 0, 0);
  return next;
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

function getWeekNumber(date) {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNumber = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  return Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
}

export function getRhythmDueKey(rhythm, now = new Date()) {
  const base = rhythm?.next_due_at ? new Date(rhythm.next_due_at) : now;
  const date = Number.isNaN(base.getTime()) ? now : base;
  const frequency = normalizeFrequency(rhythm?.frequency);
  const schedulingStyle = normalizeSchedulingStyle(rhythm?.scheduling_style);
  const year = date.getFullYear();
  let periodKey;

  if (frequency === 'weekly') {
    periodKey = `${year}-W${String(getWeekNumber(date)).padStart(2, '0')}`;
  } else if (frequency === 'monthly') {
    periodKey = `${year}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  } else if (frequency === 'yearly') {
    periodKey = String(year);
  } else if (frequency === 'custom') {
    periodKey = `${frequency}:${date.toISOString().slice(0, 10)}`;
  } else {
    periodKey = date.toISOString().slice(0, 10);
  }

  if (schedulingStyle !== 'fixed' && frequency !== 'custom') {
    const targetCount = Math.max(1, Number(rhythm?.target_frequency_count) || 1);
    const nextSlot = Math.min((Number(rhythm?.period_completion_count) || 0) + 1, targetCount);
    return `${periodKey}:${nextSlot}`;
  }

  return periodKey;
}

export function isRhythmDue(rhythm, now = new Date()) {
  if (!rhythm || rhythm.status === 'archived' || rhythm.deleted_at) {
    return false;
  }

  const timing = getRhythmTimingState(rhythm, now);
  const dueKey = getRhythmDueKey(rhythm, now);
  if (rhythm.last_completed_due_key === dueKey) {
    return false;
  }

  return timing.state === 'eligible' || timing.state === 'due' || timing.state === 'overdue';
}

export function getRhythmTimingState(rhythm, now = new Date()) {
  const fallback = {
    state: 'future',
    nextDueAt: null,
    windowStart: null,
    windowEnd: null,
    minutesUntilDue: null,
    minutesOverdue: 0,
    reason: 'Not scheduled yet',
  };

  if (!rhythm || rhythm.status === 'archived' || rhythm.deleted_at) {
    return fallback;
  }

  const nextDueAt = rhythm.next_due_at ? new Date(rhythm.next_due_at) : null;
  if (!nextDueAt || Number.isNaN(nextDueAt.getTime())) {
    return {
      ...fallback,
      reason: 'Missing next due time',
    };
  }

  const dueKey = getRhythmDueKey(rhythm, now);
  if (rhythm.last_completed_due_key === dueKey) {
    return {
      ...fallback,
      nextDueAt: nextDueAt.toISOString(),
      reason: 'Completed for this period',
    };
  }

  const range = getPreferredWindowRange(nextDueAt, rhythm.preferred_time, rhythm.scheduled_time);
  const minutesUntilDue = Math.round((range.start.getTime() - now.getTime()) / 60000);
  const minutesOverdue = Math.max(0, Math.round((now.getTime() - range.end.getTime()) / 60000));
  const preferred = getPreferredTimeKey(rhythm.preferred_time);

  if (range.type === 'anytime') {
    const sameDay = isSameDate(range.start, now);
    if (minutesOverdue > 0) {
      return {
        state: 'overdue',
        nextDueAt: nextDueAt.toISOString(),
        windowStart: range.start.toISOString(),
        windowEnd: range.end.toISOString(),
        minutesUntilDue,
        minutesOverdue,
        reason: 'Flexible rhythm is past today',
      };
    }
    if (sameDay && minutesUntilDue <= 0) {
      return {
        state: 'eligible',
        nextDueAt: nextDueAt.toISOString(),
        windowStart: range.start.toISOString(),
        windowEnd: range.end.toISOString(),
        minutesUntilDue,
        minutesOverdue,
        reason: 'Flexible timing',
      };
    }
    return {
      state: 'future',
      nextDueAt: nextDueAt.toISOString(),
      windowStart: range.start.toISOString(),
      windowEnd: range.end.toISOString(),
      minutesUntilDue,
      minutesOverdue,
      reason: 'Flexible rhythm is not relevant yet',
    };
  }

  if (now > range.end) {
    return {
      state: 'overdue',
      nextDueAt: nextDueAt.toISOString(),
      windowStart: range.start.toISOString(),
      windowEnd: range.end.toISOString(),
      minutesUntilDue,
      minutesOverdue,
      reason: range.type === 'exact' ? 'Scheduled time has passed' : `${preferred} window has passed`,
    };
  }

  if (now >= range.start && now <= range.end) {
    return {
      state: 'due',
      nextDueAt: nextDueAt.toISOString(),
      windowStart: range.start.toISOString(),
      windowEnd: range.end.toISOString(),
      minutesUntilDue,
      minutesOverdue,
      reason: range.type === 'exact' ? 'Scheduled now' : `Inside ${preferred} window`,
    };
  }

  const eligibilityLead = range.type === 'exact' ? 60 : 30;
  if (minutesUntilDue >= 0 && minutesUntilDue <= eligibilityLead) {
    return {
      state: 'eligible',
      nextDueAt: nextDueAt.toISOString(),
      windowStart: range.start.toISOString(),
      windowEnd: range.end.toISOString(),
      minutesUntilDue,
      minutesOverdue,
      reason: range.type === 'exact' ? 'Scheduled soon' : `${preferred} window soon`,
    };
  }

  return {
    state: 'future',
    nextDueAt: nextDueAt.toISOString(),
    windowStart: range.start.toISOString(),
    windowEnd: range.end.toISOString(),
    minutesUntilDue,
    minutesOverdue,
    reason: 'Scheduled for later',
  };
}

function normalizeNullablePayload(payload) {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined),
  );
}

function getPreferredTimeKey(preferredTime) {
  if (!preferredTime) {
    return 'anytime';
  }

  const value = String(preferredTime).toLowerCase();
  return TIME_WINDOWS[value] ? value : 'anytime';
}

function setTimeFromPreferred(date, preferredTime, scheduledTime = null) {
  const next = new Date(date);
  const time = scheduledTime ?? DEFAULT_WINDOW_TIMES[getPreferredTimeKey(preferredTime)];
  if (!time || preferredTime === 'anytime') {
    next.setHours(9, 0, 0, 0);
    return next;
  }

  const [hours, minutes] = time.split(':').map((part) => Number.parseInt(part, 10));
  next.setHours(Number.isNaN(hours) ? 9 : hours, Number.isNaN(minutes) ? 0 : minutes, 0, 0);
  return next;
}

function getPreferredWindowRange(date, preferredTime, scheduledTime = null) {
  const key = getPreferredTimeKey(preferredTime);

  if (scheduledTime) {
    const start = setClockTime(date, scheduledTime);
    const end = addDays(start, 0);
    const duration = 60;
    end.setMinutes(end.getMinutes() + duration);
    return { start, end, type: 'exact' };
  }

  if (key === 'anytime') {
    const start = setClockTime(date, '09:00:00');
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    return { start, end, type: 'anytime' };
  }

  const start = setClockTime(date, WINDOW_START_TIMES[key], DEFAULT_WINDOW_TIMES[key]);
  const end = setClockTime(date, WINDOW_END_TIMES[key], DEFAULT_WINDOW_TIMES[key]);
  if (TIME_WINDOWS[key]?.start > TIME_WINDOWS[key]?.end) {
    end.setDate(end.getDate() + 1);
  }

  return { start, end, type: 'preferred' };
}

function isSameDate(left, right) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function resolveFirstCandidateDate(rhythm, fromDate = new Date()) {
  const frequency = normalizeFrequency(rhythm?.frequency);
  const schedulingStyle = normalizeSchedulingStyle(rhythm?.scheduling_style);
  const now = new Date(fromDate);

  if (frequency === 'weekly' && schedulingStyle === 'fixed') {
    const fixedDays = asNumberArray(rhythm?.fixed_days ?? [rhythm?.scheduled_day]);
    const days = fixedDays.length ? fixedDays : [now.getDay()];
    const candidates = days.map((day) => {
      const candidate = new Date(now);
      const daysUntil = (day - candidate.getDay() + 7) % 7;
      candidate.setDate(candidate.getDate() + daysUntil);
      return candidate;
    });
    return candidates.sort((a, b) => a.getTime() - b.getTime())[0];
  }

  if (frequency === 'monthly' && schedulingStyle === 'fixed') {
    const fixedDates = asNumberArray(rhythm?.fixed_dates ?? [rhythm?.scheduled_month_day]);
    const dates = fixedDates.length ? fixedDates : [now.getDate()];
    const candidates = dates.map((date) => {
      const candidate = new Date(now);
      const lastDay = new Date(candidate.getFullYear(), candidate.getMonth() + 1, 0).getDate();
      candidate.setDate(Math.min(Math.max(1, date), lastDay));
      return candidate;
    });
    return candidates.sort((a, b) => a.getTime() - b.getTime())[0];
  }

  if (frequency === 'yearly') {
    const candidate = new Date(now);
    const month = Math.min(12, Math.max(1, Number(rhythm?.scheduled_month) || now.getMonth() + 1)) - 1;
    const day = Math.min(31, Math.max(1, Number(rhythm?.scheduled_month_day) || now.getDate()));
    candidate.setMonth(month, 1);
    const lastDay = new Date(candidate.getFullYear(), month + 1, 0).getDate();
    candidate.setDate(Math.min(day, lastDay));
    return candidate;
  }

  return now;
}

export function calculateInitialDue(rhythm, fromDate = new Date()) {
  let candidate = resolveFirstCandidateDate(rhythm, fromDate);
  let range = getPreferredWindowRange(candidate, rhythm?.preferred_time, rhythm?.scheduled_time);

  if (range.end <= fromDate || (range.type === 'exact' && range.start < fromDate)) {
    candidate = calculateNextDue(rhythm, fromDate);
    return candidate;
  }

  return range.start.toISOString();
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

  return setTimeFromPreferred(next, rhythm?.preferred_time, rhythm?.scheduled_time).toISOString();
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

  const allLocalItems = await getLocalItems(LOCAL_COLLECTIONS.rhythms, userId, {
    includeDeleted: true,
  });
  const localRhythms = allLocalItems
    .map(materializeLocalItem)
    .filter((rhythm) => rhythm?.status === 'active' && !rhythm.deleted_at);

  try {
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

    const localByRemote = new Map(
      allLocalItems
        .map(materializeLocalItem)
        .filter(
          (rhythm) => rhythm?.remote_id && (rhythm.sync_status !== 'synced' || rhythm.deleted_at),
        )
        .map((rhythm) => [rhythm.remote_id, rhythm]),
    );
    await Promise.all(
      (data ?? [])
        .filter((rhythm) => !localByRemote.has(rhythm.id))
        .map((rhythm) =>
          saveLocalItem(LOCAL_COLLECTIONS.rhythms, userId, rhythm, {
            local_id: rhythm.id,
            remote_id: rhythm.id,
            sync_status: 'synced',
            prefix: 'rhythm',
          }).catch((error) => {
            if (__DEV__) {
              console.warn('[rhythms] local cache write skipped:', error?.message ?? error);
            }
          }),
        ),
    );
    return dedupeRhythmsById([
      ...(data ?? [])
        .map((rhythm) => localByRemote.get(rhythm.id) ?? rhythm)
        .filter((rhythm) => !rhythm.deleted_at && rhythm.status === 'active'),
      ...localRhythms.filter((rhythm) => !rhythm.remote_id),
    ]);
  } catch (error) {
    if (__DEV__) {
      console.warn('[rhythms] cloud fetch failed; using local rhythms:', error?.message ?? error);
    }
    return dedupeRhythmsById(localRhythms);
  }
}

export async function getDueRhythms(userId) {
  requireUser(userId);

  const now = new Date().toISOString();
  return (await getRhythms(userId))
    .filter((rhythm) => rhythm.next_due_at && rhythm.next_due_at <= now)
    .sort((a, b) => new Date(a.next_due_at).getTime() - new Date(b.next_due_at).getTime());
}

export async function createRhythm(userId, rhythmData) {
  requireUser(userId);

  const {
    id,
    local_id,
    remote_id,
    sync_status,
    sync_error,
    deleted_at,
    last_sync_attempt_at,
    ...rhythmFields
  } = rhythmData ?? {};

  const payload = normalizeNullablePayload({
    ...rhythmFields,
    user_id: userId,
    status: 'active',
    created_at: rhythmFields.created_at ?? new Date().toISOString(),
    scheduling_style: rhythmFields.scheduling_style ?? 'fixed',
    target_frequency_count: rhythmFields.target_frequency_count ?? 1,
    preferred_time: rhythmFields.preferred_time ?? 'anytime',
    scheduled_time: rhythmFields.scheduled_time ?? null,
  });
  payload.period_started_at =
    rhythmFields.period_started_at ?? getPeriodStart(new Date(), payload.frequency).toISOString();
  payload.period_completion_count = rhythmFields.period_completion_count ?? 0;
  payload.next_due_at = rhythmFields.next_due_at ?? calculateInitialDue(payload, new Date());

  const local = await saveLocalItem(LOCAL_COLLECTIONS.rhythms, userId, payload, { prefix: 'rhythm' });
  if (__DEV__) {
    console.log('[sync] rhythm local save success', {
      hasUserId: Boolean(userId),
      source: payload.source ?? null,
      localId: Boolean(local.local_id),
      remoteId: Boolean(local.remote_id),
    });
  }
  await enqueueSyncOperation({
    type: 'create_rhythm',
    entity: 'rhythm',
    local_id: local.local_id,
    payload,
  });
  if (__DEV__) {
    console.log('[sync] rhythm create queued', {
      source: payload.source ?? null,
      localId: Boolean(local.local_id),
    });
  }
  void processSyncQueue();

  return materializeLocalItem(local);
}

export async function updateRhythm(rhythmId, userId, updates) {
  requireUser(userId);

  const payload = normalizeNullablePayload({ ...updates });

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
    'scheduled_time',
  ].some((key) => Object.prototype.hasOwnProperty.call(payload, key));

  if (shouldRecalculateDue && !Object.prototype.hasOwnProperty.call(payload, 'next_due_at')) {
    let current = materializeLocalItem(await findLocalItem(LOCAL_COLLECTIONS.rhythms, rhythmId, userId));
    if (!current) {
      try {
        const { data, error } = await supabase
          .from('rhythms')
          .select('*')
          .eq('id', rhythmId)
          .eq('user_id', userId)
          .single();

        if (error) {
          throw error;
        }
        current = data;
      } catch (error) {
        if (__DEV__) {
          console.warn('[rhythms] recalc lookup failed:', error?.message ?? error);
        }
      }
    }

    payload.next_due_at = calculateInitialDue({ ...(current ?? {}), ...payload }, new Date());
  }

  let local = await findLocalItem(LOCAL_COLLECTIONS.rhythms, rhythmId, userId);
  if (!local) {
    local = await saveLocalItem(
      LOCAL_COLLECTIONS.rhythms,
      userId,
      { id: rhythmId, user_id: userId, ...payload },
      { local_id: rhythmId, remote_id: rhythmId, sync_status: 'synced', prefix: 'rhythm' },
    );
  }

  const updated = await updateLocalItem(LOCAL_COLLECTIONS.rhythms, local.local_id, userId, payload);
  await enqueueSyncOperation({
    type: 'update_rhythm',
    entity: 'rhythm',
    local_id: updated.local_id,
    remote_id: updated.remote_id,
    payload,
  });
  void processSyncQueue();

  const materialized = materializeLocalItem(updated);
  if (shouldRecalculateDue) {
    cancelRhythmReminders(materialized, rhythmId);
  }

  return materialized;
}

export async function archiveRhythm(rhythmId, userId) {
  requireUser(userId);

  const local =
    (await findLocalItem(LOCAL_COLLECTIONS.rhythms, rhythmId, userId)) ??
    (await saveLocalItem(
      LOCAL_COLLECTIONS.rhythms,
      userId,
      { id: rhythmId, user_id: userId, status: 'archived' },
      { local_id: rhythmId, remote_id: rhythmId, sync_status: 'synced', prefix: 'rhythm' },
    ));
  const deleted = await softDeleteLocalItem(LOCAL_COLLECTIONS.rhythms, local.local_id, userId);
  await enqueueSyncOperation({
    type: 'delete_rhythm',
    entity: 'rhythm',
    local_id: deleted.local_id,
    remote_id: deleted.remote_id ?? rhythmId,
    payload: { user_id: userId },
  });
  void processSyncQueue();

  cancelRhythmReminders(deleted, rhythmId);
  return materializeLocalItem(deleted);
}

export async function completeRhythm(rhythmId, userId, dueKey = null) {
  requireUser(userId);
  const completionKey = `${userId}:${rhythmId}:${dueKey ?? 'current'}`;
  if (completingRhythms.has(completionKey)) {
    const inFlight = materializeLocalItem(await findLocalItem(LOCAL_COLLECTIONS.rhythms, rhythmId, userId));
    return inFlight;
  }

  completingRhythms.add(completionKey);

  try {
    let rhythm = materializeLocalItem(await findLocalItem(LOCAL_COLLECTIONS.rhythms, rhythmId, userId));
    if (!rhythm) {
      const { data, error } = await supabase
        .from('rhythms')
        .select('*')
        .eq('id', rhythmId)
        .eq('user_id', userId)
        .single();

      if (error) {
        throw error;
      }
      rhythm = data;
    }

    const now = new Date().toISOString();
    const nextDueKey = dueKey ?? getRhythmDueKey(rhythm, new Date(now));
    const previousDueKey = rhythm.last_completed_due_key ?? null;
    if (previousDueKey === nextDueKey) {
      if (__DEV__) {
        if (__DEV__) console.log('[rhythms] complete idempotent:', {
          rhythm_id: rhythmId,
          dueKey: nextDueKey,
          previous_last_completed_due_key: previousDueKey,
          streakIncremented: false,
          newStreak: rhythm.current_streak ?? 0,
        });
      }
      return {
        ...rhythm,
        already_completed: true,
        completed_due_key: nextDueKey,
      };
    }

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

    const updated = await updateRhythm(rhythmId, userId, {
      current_streak: currentStreak,
      longest_streak: longestStreak,
      completion_rate: completionRate,
      period_completion_count: targetMet || schedulingStyle === 'fixed' ? 0 : periodCompletionCount,
      period_started_at: completionState.periodStart.toISOString(),
      last_completed_at: now,
      last_completed_due_key: nextDueKey,
      next_due_at: targetMet || schedulingStyle === 'fixed'
        ? calculateNextDue(
            { ...rhythm, period_completion_count: 0 },
            targetMet ? addDays(completionState.periodEnd, 1) : now,
          )
        : calculateNextDue(rhythm, now),
    });

    if (__DEV__) {
      if (__DEV__) console.log('[rhythms] completed:', {
        rhythm_id: rhythmId,
        dueKey: nextDueKey,
        previous_last_completed_due_key: previousDueKey,
        streakIncremented: true,
        newStreak: updated?.current_streak ?? currentStreak,
      });
    }

    cancelRhythmReminders(updated, rhythmId);
    return {
      ...updated,
      already_completed: false,
      completed_due_key: nextDueKey,
    };
  } finally {
    completingRhythms.delete(completionKey);
  }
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

  const date = new Date();
  date.setHours(currentHour, 0, 0, 0);
  const inPreferredTime = isWithinPreferredTime(rhythm, date);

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
