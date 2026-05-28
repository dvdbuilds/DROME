import { createRhythm } from './rhythmManager';
import { ensureProgressForAllRhythms } from './rhythmProgress';
import { trackBehavioralEvent } from './behavioralEvents';

const BROAD_TIMES = new Set(['anytime', 'morning', 'afternoon', 'evening', 'night']);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function cleanNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function normalizeBroadTime(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return BROAD_TIMES.has(normalized) ? normalized : null;
}

function normalizeExactTime(value) {
  const raw = String(value ?? '').trim();
  const match = raw.match(TIME_PATTERN);
  if (!match) return null;
  return `${match[1]}:${match[2]}${match[3] ? `:${match[3]}` : ''}`;
}

export function normalizeRhythmTiming(draft = {}) {
  let preferredTime = normalizeBroadTime(draft.preferred_time) ?? 'anytime';
  let scheduledTime = null;
  const scheduledBroadTime = normalizeBroadTime(draft.scheduled_time);
  const scheduledExactTime = normalizeExactTime(draft.scheduled_time);
  const preferredExactTime = normalizeExactTime(draft.preferred_time);

  if (scheduledBroadTime) {
    preferredTime = scheduledBroadTime;
  } else if (scheduledExactTime) {
    scheduledTime = scheduledExactTime;
  } else if (draft.scheduled_time) {
    if (__DEV__) {
      console.warn('[sync] invalid rhythm scheduled_time removed', {
        hasScheduledTime: true,
      });
    }
  }

  if (!scheduledTime && preferredExactTime) {
    scheduledTime = preferredExactTime;
    preferredTime = 'anytime';
  }

  if (__DEV__) {
    if (__DEV__) console.log('[sync] rhythm timing normalized', {
      preferred_time: preferredTime,
      hasScheduledTime: Boolean(scheduledTime),
    });
  }

  return {
    preferred_time: preferredTime,
    scheduled_time: scheduledTime,
  };
}

function stripDraftIdentity(draft = {}) {
  const draftFields = { ...draft };
  delete draftFields.id;
  delete draftFields.local_id;
  delete draftFields.remote_id;
  delete draftFields.sync_status;
  delete draftFields.sync_error;
  delete draftFields.deleted_at;
  delete draftFields.last_sync_attempt_at;
  return draftFields;
}

export function normalizeRhythmDraft(draft = {}, options = {}) {
  const draftFields = stripDraftIdentity(draft);
  const title = String(draftFields.title ?? '').trim();
  const frequency = draftFields.frequency ?? 'daily';
  const schedulingStyle = draftFields.scheduling_style ?? 'flexible';
  const timing = normalizeRhythmTiming(draftFields);

  return {
    ...draftFields,
    title,
    frequency,
    scheduling_style: schedulingStyle,
    fixed_days: frequency === 'weekly' && schedulingStyle === 'fixed' ? draftFields.fixed_days ?? null : null,
    fixed_dates: frequency === 'monthly' && schedulingStyle === 'fixed' ? draftFields.fixed_dates ?? null : null,
    preferred_days: draftFields.preferred_days ?? null,
    preferred_dates: draftFields.preferred_dates ?? null,
    target_frequency_count: draftFields.target_frequency_count ?? null,
    target_frequency_unit: draftFields.target_frequency_unit ?? null,
    scheduled_day:
      draftFields.scheduled_day ?? (Array.isArray(draftFields.fixed_days) ? draftFields.fixed_days[0] : null),
    scheduled_month_day:
      draftFields.scheduled_month_day ?? (Array.isArray(draftFields.fixed_dates) ? draftFields.fixed_dates[0] : null),
    preferred_time: timing.preferred_time,
    scheduled_time: timing.scheduled_time,
    estimated_minutes: cleanNumber(draftFields.estimated_minutes),
    auto_surface: draftFields.auto_surface !== false,
    needs_breakdown: draftFields.needs_breakdown === true,
    source: options.source ?? draftFields.source ?? 'unknown',
  };
}

export async function createRhythmFromDraft(draft, options = {}) {
  const payload = normalizeRhythmDraft(draft, options);
  if (__DEV__) {
    if (__DEV__) console.log('[sync] createRhythmFromDraft called');
    if (__DEV__) console.log('[sync] rhythm draft source', payload.source);
    if (__DEV__) console.log('[sync] rhythm has user id', Boolean(options.userId));
  }

  if (!payload.title) {
    throw new Error('Rhythm title is required.');
  }

  const created = await createRhythm(options.userId, payload);
  void ensureProgressForAllRhythms(options.userId, [created]);
  void trackBehavioralEvent('rhythm_created', {
    userId: options.userId,
    rhythm_id: created?.id ?? created?.remote_id,
    source: payload.source,
    metadata: {
      frequency: payload.frequency,
      scheduling_style: payload.scheduling_style,
      has_scheduled_time: Boolean(payload.scheduled_time),
    },
  });
  if (__DEV__) {
    if (__DEV__) console.log('[sync] rhythm local save success');
    if (__DEV__) console.log('[sync] rhythm saved', {
      local: true,
      remoteQueuedOrSaved: true,
      source: payload.source,
    });
  }
  return created;
}
