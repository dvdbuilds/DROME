import { getLocalItems, LOCAL_COLLECTIONS, materializeLocalItem } from './localStore';
import { addToEventQueue, processSyncQueue } from './sync';
import { supabase } from './supabase';

const SUPPORTED_EVENT_TYPES = new Set([
  'task_completed',
  'task_skipped',
  'task_created',
  'task_broken_down',
  'micro_step_completed',
  'brain_dump_submitted',
  'rhythm_created',
  'rhythm_completed',
  'rhythm_skipped',
  'flow_state_started',
  'flow_state_completed',
  'circle_joined',
  'circle_started',
  'circle_completed',
  'reentry_viewed',
  'reentry_start_small_tapped',
  'notification_tapped',
  'nearby_reminder_sent',
]);

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE_METADATA_KEYS = new Set([
  'title',
  'task_title',
  'rhythm_title',
  'text',
  'body',
  'message',
  'brain_dump',
  'brain_dump_text',
  'commitment',
  'commitment_text',
  'invite_code',
  'code',
  'email',
  'display_name',
  'latitude',
  'longitude',
  'coordinates',
  'location',
  'place_name',
]);

function safeUuid(value) {
  const stringValue = String(value ?? '');
  return UUID_PATTERN.test(stringValue) ? stringValue : null;
}

function safeInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : null;
}

function dayName(value, date) {
  if (typeof value === 'string' && value.trim()) {
    const normalized = value.trim().toLowerCase();
    if (DAY_NAMES.includes(normalized)) return normalized;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    return DAY_NAMES[Math.max(0, Math.min(6, Math.round(numeric)))] ?? null;
  }
  return DAY_NAMES[date.getDay()];
}

function sanitizeMetadata(metadata = {}) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
  return Object.fromEntries(
    Object.entries(metadata)
      .filter(([key, value]) => {
        const normalizedKey = String(key ?? '').trim().toLowerCase();
        if (!normalizedKey || PRIVATE_METADATA_KEYS.has(normalizedKey)) return false;
        if (value === undefined || value === null) return false;
        if (typeof value === 'object') return false;
        return ['string', 'number', 'boolean'].includes(typeof value);
      })
      .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 80) : value]),
  );
}

async function currentUserId(explicitUserId = null) {
  if (explicitUserId) return explicitUserId;
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? null;
}

export function buildBehavioralEventPayload(payload = {}) {
  const now = payload.created_at ? new Date(payload.created_at) : new Date();
  const safeDate = Number.isNaN(now.getTime()) ? new Date() : now;
  const metadata = sanitizeMetadata(payload.metadata);

  return {
    user_id: payload.user_id ?? payload.userId ?? null,
    event_type: String(payload.event_type ?? payload.eventType ?? '').trim(),
    task_id: safeUuid(payload.task_id ?? payload.taskId),
    rhythm_id: safeUuid(payload.rhythm_id ?? payload.rhythmId),
    flow_state_id: safeUuid(payload.flow_state_id ?? payload.flowStateId),
    circle_room_id: safeUuid(payload.circle_room_id ?? payload.circleRoomId),
    task_category: payload.task_category ?? payload.category ?? null,
    hour_of_day: safeInteger(payload.hour_of_day ?? safeDate.getHours()),
    day_of_week: dayName(payload.day_of_week, safeDate),
    momentum_at_event: safeInteger(payload.momentum_at_event ?? payload.momentum),
    consecutive_skips_at_event: safeInteger(payload.consecutive_skips_at_event ?? payload.consecutiveSkips),
    work_period_duration_minutes: safeInteger(
      payload.work_period_duration_minutes ?? payload.session_duration_at_event ?? payload.workPeriodDurationMinutes,
    ),
    difficulty_level: safeInteger(payload.difficulty_level ?? payload.difficultyLevel),
    source: payload.source ? String(payload.source).slice(0, 80) : null,
    metadata,
    synced: false,
    created_at: safeDate.toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export async function trackBehavioralEvent(eventType, payload = {}) {
  const normalizedType = String(eventType ?? '').trim();
  if (!SUPPORTED_EVENT_TYPES.has(normalizedType)) {
    return { ok: false, reason: 'unsupported_event_type' };
  }

  try {
    const userId = await currentUserId(payload.user_id ?? payload.userId);
    if (!userId) return { ok: false, reason: 'missing_user' };

    const event = buildBehavioralEventPayload({
      ...payload,
      user_id: userId,
      event_type: normalizedType,
    });
    const result = await addToEventQueue(event);
    return result?.ok ? { ok: true, event } : { ok: false, reason: 'queue_failed' };
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-events] track skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'track_failed' };
  }
}

export async function getLocalBehavioralEvents(userId, limit = 500) {
  if (!userId) return [];
  try {
    const records = await getLocalItems(LOCAL_COLLECTIONS.behavioralEvents, userId, { includeDeleted: false });
    return records
      .map(materializeLocalItem)
      .filter(Boolean)
      .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())
      .slice(0, limit);
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-events] local read skipped:', error?.message ?? error);
    }
    return [];
  }
}

export async function syncBehavioralEvent(event) {
  const payload = buildBehavioralEventPayload(event);
  if (!payload.user_id || !payload.event_type) {
    return { ok: false, reason: 'invalid_event' };
  }

  try {
    const queued = await addToEventQueue(payload);
    if (!queued?.ok) return { ok: false, reason: 'queue_failed' };
    void processSyncQueue();
    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[behavioral-events] sync skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'sync_failed' };
  }
}
