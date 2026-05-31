import { trackEvent } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';
import {
  completeRhythm,
  getRhythms,
  getRhythmDueKey,
  getRhythmTimingState,
} from './rhythmManager';
import { updateRhythmProgressAfterCompletion } from './rhythmProgress';
import { supabase } from './supabase';

const SUPPORTED_URGENCIES = new Set(['low', 'medium', 'high', 'critical']);

function asDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isSameDay(left, right) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function isInactiveRhythm(rhythm = {}) {
  const status = String(rhythm.status ?? '').trim().toLowerCase();
  return Boolean(
    !rhythm ||
      rhythm.deleted_at ||
      rhythm.archived_at ||
      rhythm.paused === true ||
      ['archived', 'deleted', 'paused'].includes(status),
  );
}

function parseScheduledTime(scheduledTime) {
  const match = String(scheduledTime ?? '').match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function scheduledDateFor(rhythm, now) {
  const base = asDate(rhythm?.next_due_at) ?? asDate(rhythm?.due_date) ?? now;
  const scheduled = parseScheduledTime(rhythm?.scheduled_time);
  if (!scheduled) return null;
  const date = new Date(base);
  date.setHours(scheduled.hour, scheduled.minute, 0, 0);
  return date;
}

function hasCompletedCurrentDue(rhythm, now) {
  const dueKey = getRhythmDueKey(rhythm, now);
  return Boolean(dueKey && rhythm?.last_completed_due_key === dueKey);
}

export function isRhythmDue(rhythm, now = new Date()) {
  const current = asDate(now) ?? new Date();
  if (isInactiveRhythm(rhythm) || hasCompletedCurrentDue(rhythm, current)) {
    return false;
  }

  const timing = getRhythmTimingState(rhythm, current);
  if (['eligible', 'due', 'overdue'].includes(timing?.state)) {
    return true;
  }

  const nextDueAt = asDate(rhythm?.next_due_at);
  if (nextDueAt && current >= nextDueAt) {
    return true;
  }

  const scheduledAt = scheduledDateFor(rhythm, current);
  if (scheduledAt && isSameDay(scheduledAt, current) && current >= scheduledAt) {
    return true;
  }

  const dueDate = asDate(rhythm?.due_date ?? rhythm?.next_due_at);
  return Boolean(dueDate && isSameDay(dueDate, current) && !rhythm?.scheduled_time);
}

export function getRhythmUrgency(rhythm, now = new Date()) {
  const current = asDate(now) ?? new Date();
  if (isInactiveRhythm(rhythm)) return 'low';

  const scheduledAt = scheduledDateFor(rhythm, current);
  if (scheduledAt && current >= scheduledAt) {
    return 'high';
  }

  const timing = getRhythmTimingState(rhythm, current);
  if (timing?.state === 'overdue') return 'critical';
  if (timing?.state === 'due') return 'high';

  const hour = current.getHours();
  if (hour < 12) return 'low';
  if (hour < 17) return 'medium';
  if (hour < 21) return 'high';
  return 'critical';
}

function difficultyFromRhythm(rhythm = {}) {
  if (rhythm.difficulty) return rhythm.difficulty;
  if (rhythm.difficulty_level) return rhythm.difficulty_level;
  if (Number(rhythm.estimated_minutes) >= 45) return 4;
  if (Number(rhythm.estimated_minutes) >= 25) return 3;
  return 2;
}

export function rhythmToExecutionItem(rhythm, now = new Date()) {
  if (!rhythm || isInactiveRhythm(rhythm)) return null;

  const current = asDate(now) ?? new Date();
  const rhythmId = rhythm.remote_id ?? rhythm.id ?? rhythm.local_id;
  if (!rhythmId) return null;

  const dueKey = getRhythmDueKey(rhythm, current);
  const timing = getRhythmTimingState(rhythm, current);
  const urgency = getRhythmUrgency(rhythm, current);
  const safeUrgency = SUPPORTED_URGENCIES.has(urgency) ? urgency : 'low';

  return {
    id: `rhythm:${rhythmId}:${dueKey ?? 'current'}`,
    type: 'rhythm',
    title: rhythm.title,
    category: rhythm.category ?? 'rhythm',
    difficulty: difficultyFromRhythm(rhythm),
    estimated_minutes: rhythm.estimated_minutes ?? null,
    preferred_time: rhythm.preferred_time ?? null,
    due_date: rhythm.next_due_at ?? rhythm.due_date ?? null,
    source: 'rhythm',
    rhythm_id: rhythmId,
    local_rhythm_id: rhythm.local_id ?? null,
    remote_id: rhythm.remote_id ?? null,
    due_key: dueKey,
    timing_state: timing?.state ?? null,
    timing_reason: timing?.reason ?? null,
    timing,
    rhythm_urgency: safeUrgency,
    is_actionable: true,
    scheduled_time: rhythm.scheduled_time ?? null,
    next_due_at: rhythm.next_due_at ?? null,
    streak: rhythm.current_streak ?? 0,
    current_streak: rhythm.current_streak ?? 0,
    micro_steps: rhythm.micro_steps ?? null,
    status: 'active',
    skip_count: rhythm.defer_count ?? rhythm.skip_count ?? 0,
    created_at: rhythm.next_due_at ?? rhythm.created_at ?? new Date().toISOString(),
    original_rhythm: rhythm,
  };
}

export function getDueRhythmExecutionItems(rhythms = [], now = new Date()) {
  if (!Array.isArray(rhythms)) return [];
  const items = rhythms
    .filter((rhythm) => isRhythmDue(rhythm, now))
    .map((rhythm) => rhythmToExecutionItem(rhythm, now))
    .filter(Boolean);
  const seen = new Set();
  return items.filter((item) => {
    const key = `${item.rhythm_id ?? item.id}:${item.due_key ?? 'current'}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function parseRhythmExecutionId(value) {
  const parts = String(value ?? '').split(':');
  if (parts[0] !== 'rhythm' && parts[0] !== 'rhythm_instance') {
    return { rhythmId: value, dueKey: null };
  }
  return {
    rhythmId: parts[1] ?? null,
    dueKey: parts.length > 2 ? parts.slice(2).join(':') : null,
  };
}

export async function markRhythmCompletedFromExecution(rhythmId) {
  const parsed = parseRhythmExecutionId(rhythmId);
  if (!parsed.rhythmId) {
    return { ok: false, reason: 'missing_rhythm_id' };
  }

  const { data } = await supabase.auth.getUser();
  const userId = data?.user?.id ?? null;
  if (!userId) {
    return { ok: false, reason: 'missing_user' };
  }

  const currentRhythm = (await getRhythms(userId).catch(() => []))
    .find((item) =>
      [item?.id, item?.remote_id, item?.local_id]
        .filter(Boolean)
        .map(String)
        .includes(String(parsed.rhythmId)),
    );
  const dueKey = parsed.dueKey ?? (currentRhythm ? getRhythmDueKey(currentRhythm, new Date()) : null);
  const timingState = currentRhythm ? getRhythmTimingState(currentRhythm).state : null;
  if (currentRhythm?.last_completed_due_key && currentRhythm.last_completed_due_key === dueKey) {
    return {
      ok: true,
      rhythm: currentRhythm,
      progress: null,
      dueKey,
      timingState,
      alreadyCompleted: true,
    };
  }

  const rhythm = await completeRhythm(parsed.rhythmId, userId, dueKey);
  if (rhythm?.already_completed) {
    return {
      ok: true,
      rhythm,
      progress: null,
      dueKey,
      timingState: getRhythmTimingState(rhythm).state,
      alreadyCompleted: true,
    };
  }

  const progress = await updateRhythmProgressAfterCompletion(rhythm, {
    userId,
    dueKey,
  });

  void import('./smartReminders')
    .then(({ cancelSmartReminderForItem }) =>
      cancelSmartReminderForItem(rhythm?.remote_id ?? rhythm?.id ?? parsed.rhythmId),
    )
    .catch(() => null);

  void trackBehavioralEvent('rhythm_completed', {
    userId,
    rhythm_id: rhythm?.remote_id ?? rhythm?.id ?? parsed.rhythmId,
    task_category: rhythm?.category ?? 'rhythm',
    difficulty_level: rhythm?.difficulty ?? rhythm?.difficulty_level ?? null,
    source: 'execution',
  });
  trackEvent('rhythm_completed_from_execution', {
    urgency: getRhythmUrgency(rhythm),
    preferred_time: rhythm?.preferred_time ?? null,
    difficulty_level: rhythm?.difficulty ?? rhythm?.difficulty_level ?? null,
  });

  return {
    ok: true,
    rhythm,
    progress,
    dueKey,
    timingState: getRhythmTimingState(rhythm).state,
    alreadyCompleted: false,
  };
}
