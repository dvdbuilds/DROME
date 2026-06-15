import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import {
  LOCAL_COLLECTIONS,
  enqueueSyncOperation,
  findLocalItem,
  getLocalItems,
  getSyncQueue,
  markLocalFailed,
  markLocalSynced,
  materializeLocalItem,
  saveLocalItem,
  updateSyncOperation,
  writeSyncQueue,
} from './localStore';
import { ensureProgressForAllRhythms } from './rhythmProgress';
import { restoreGlobalProgress } from './globalProgress';
import { supabase } from './supabase';

export const EVENT_QUEUE_KEY = 'event_queue';
export const CACHE_WRITE_QUEUE_KEY = 'cache_write_queue';
const BACKGROUND_SYNC_TASK = 'drome-offline-sync';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SYNCED_EVENTS = 100;
const RETRY_BASE_MS = 30 * 1000;

let unsubscribeNetInfo = null;
let listenersInitialized = false;
let taskDefined = false;
let lastReconnectSyncAt = 0;
let syncQueuePromise = null;

function createId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  const bytes =
    typeof Crypto.getRandomBytes === 'function'
      ? Crypto.getRandomBytes(16)
      : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function shortSyncId(value) {
  if (!value) return null;
  const text = String(value);
  return text.length <= 12 ? text : `${text.slice(0, 8)}...${text.slice(-4)}`;
}

function isOnlineState(state) {
  return Boolean(state?.isConnected && state?.isInternetReachable !== false);
}

async function isOnline() {
  try {
    return isOnlineState(await NetInfo.fetch());
  } catch {
    return false;
  }
}

async function readQueue(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (__DEV__) {
      console.warn(`[sync] failed to read ${key}:`, error?.message ?? error);
    }
    return [];
  }
}

async function writeQueue(key, queue) {
  await AsyncStorage.setItem(key, JSON.stringify(queue));
}

function normalizeEvent(event) {
  const now = new Date();
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const dayValue = event.day_of_week ?? event.dayOfWeek ?? now.getDay();
  const numericDay = Number(dayValue);
  const normalizedDay =
    typeof dayValue === 'string' && dayNames.includes(dayValue.toLowerCase())
      ? dayValue.toLowerCase()
      : dayNames[Math.max(0, Math.min(6, Number.isFinite(numericDay) ? Math.round(numericDay) : now.getDay()))];
  const momentumValue = event.momentum_at_event ?? event.momentum;
  const difficultyValue = event.difficulty_level ?? event.difficultyLevel;
  return {
    id: event.id ?? createId(),
    event_type: event.event_type ?? event.eventType,
    task_id: event.task_id ?? event.taskId ?? null,
    rhythm_id: event.rhythm_id ?? event.rhythmId ?? null,
    flow_state_id: event.flow_state_id ?? event.flowStateId ?? null,
    circle_room_id: event.circle_room_id ?? event.circleRoomId ?? null,
    task_category: event.task_category ?? event.category ?? null,
    user_id: event.user_id ?? event.userId,
    hour_of_day: event.hour_of_day ?? now.getHours(),
    day_of_week: normalizedDay,
    momentum_at_event: Number.isFinite(Number(momentumValue)) ? Math.round(Number(momentumValue)) : null,
    consecutive_skips_at_event:
      event.consecutive_skips_at_event ?? event.consecutiveSkips ?? null,
    work_period_duration_minutes:
      event.work_period_duration_minutes ?? event.session_duration_at_event ?? event.sessionDuration ?? null,
    difficulty_level: Number.isFinite(Number(difficultyValue)) ? Math.round(Number(difficultyValue)) : null,
    source: event.source ?? null,
    metadata: event.metadata ?? {},
    synced: false,
    created_at: event.created_at ?? now.toISOString(),
    updated_at: event.updated_at ?? now.toISOString(),
  };
}

function collectionForEntity(entity) {
  if (entity === 'task') return LOCAL_COLLECTIONS.tasks;
  if (entity === 'rhythm') return LOCAL_COLLECTIONS.rhythms;
  if (entity === 'brain_dump') return LOCAL_COLLECTIONS.brainDumps;
  if (entity === 'behavioral_event') return LOCAL_COLLECTIONS.behavioralEvents;
  if (entity === 'classification_correction') return LOCAL_COLLECTIONS.classificationCorrections;
  return null;
}

function tableForEntity(entity) {
  if (entity === 'task') return 'tasks';
  if (entity === 'rhythm') return 'rhythms';
  if (entity === 'behavioral_event') return 'behavioral_events';
  if (entity === 'classification_correction') return 'classification_corrections';
  return null;
}

function stripLocalFields(payload = {}) {
  const {
    local_id,
    remote_id,
    sync_status,
    sync_error,
    last_sync_attempt_at,
    deleted_at,
    ...clean
  } = payload;
  return clean;
}

function removeUndefinedFields(payload = {}) {
  return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
}

const RHYTHM_BROAD_TIMES = new Set(['anytime', 'morning', 'afternoon', 'evening', 'night']);
const RHYTHM_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function normalizeRhythmBroadTime(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return RHYTHM_BROAD_TIMES.has(normalized) ? normalized : null;
}

function normalizeRhythmExactTime(value) {
  const raw = String(value ?? '').trim();
  const match = raw.match(RHYTHM_TIME_PATTERN);
  if (!match) return null;
  return `${match[1]}:${match[2]}${match[3] ? `:${match[3]}` : ''}`;
}

function sanitizeRhythmRemotePayload(payload = {}) {
  const next = { ...payload };
  let preferredTime = normalizeRhythmBroadTime(next.preferred_time) ?? 'anytime';
  let scheduledTime = null;
  const scheduledBroadTime = normalizeRhythmBroadTime(next.scheduled_time);
  const scheduledExactTime = normalizeRhythmExactTime(next.scheduled_time);
  const preferredExactTime = normalizeRhythmExactTime(next.preferred_time);

  if (scheduledBroadTime) {
    preferredTime = scheduledBroadTime;
  } else if (scheduledExactTime) {
    scheduledTime = scheduledExactTime;
  } else if (next.scheduled_time) {
    scheduledTime = null;
  }

  if (!scheduledTime && preferredExactTime) {
    scheduledTime = preferredExactTime;
    preferredTime = 'anytime';
  }

  next.preferred_time = preferredTime;
  next.scheduled_time = scheduledTime;

  if (__DEV__) {
    if (__DEV__) console.log('[sync] rhythm final remote payload timing', {
      preferred_time: next.preferred_time,
      scheduled_time: next.scheduled_time,
      scheduled_time_type: typeof next.scheduled_time,
    });
  }

  return next;
}

function normalizePayloadForTable(table, payload = {}) {
  if (table !== 'rhythms') {
    return payload;
  }

  return sanitizeRhythmRemotePayload(payload);
}

function missingColumnName(error) {
  const message = String(error?.message ?? error ?? '');
  const match =
    message.match(/'([^']+)' column/i) ??
    message.match(/column "([^"]+)"/i) ??
    message.match(/Could not find the '([^']+)'/i);
  return match?.[1] ?? null;
}

async function insertWithOptionalColumnRetry(table, payload) {
  let cleanPayload = removeUndefinedFields(normalizePayloadForTable(table, payload));
  const droppedColumns = [];

  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (__DEV__ && table === 'rhythms') {
      if (__DEV__) console.log('[sync] rhythm remote insert start', {
        table,
        source: cleanPayload.source ?? null,
        hasUserId: Boolean(cleanPayload.user_id),
      });
    }

    const query = cleanPayload.id
      ? supabase.from(table).upsert(cleanPayload, { onConflict: 'id' })
      : supabase.from(table).insert(cleanPayload);
    const { data, error } = await query.select('*').single();
    if (!error) {
      if (__DEV__ && table === 'rhythms') {
        if (__DEV__) console.log('[sync] rhythm remote insert success', {
          source: cleanPayload.source ?? null,
        });
      }
      return { data, error: null, droppedColumns };
    }

    if (__DEV__ && table === 'rhythms') {
      console.warn('[sync] rhythm remote insert error code/message', {
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      });
    }

    const missing = missingColumnName(error);
    if (!missing || !Object.prototype.hasOwnProperty.call(cleanPayload, missing)) {
      return { data, error, droppedColumns };
    }

    cleanPayload = { ...cleanPayload };
    delete cleanPayload[missing];
    droppedColumns.push(missing);
    if (__DEV__) {
      console.warn('[sync] retrying insert without missing column:', {
        table,
        column: missing,
      });
    }
  }

  return {
    data: null,
    error: new Error(`Too many missing columns while syncing ${table}.`),
    droppedColumns,
  };
}

function createOperationKey(operation) {
  if (!operation?.type?.startsWith('create_')) return null;
  const stableId = operation.remote_id ?? operation.payload?.id ?? null;
  if (stableId) return `${operation.type}:${operation.entity}:${stableId}`;
  return `${operation.type}:${operation.entity}:local:${operation.local_id}`;
}

async function dedupePendingCreateOperations(queue) {
  const beforeTaskCreates = queue.filter((item) => item.type === 'create_task' && item.status !== 'synced').length;
  const byKey = new Map();
  const passthrough = [];

  for (const operation of queue) {
    const key = createOperationKey(operation);
    if (!key || operation.status === 'synced') {
      passthrough.push(operation);
      continue;
    }

    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, operation);
      continue;
    }

    const currentTime = new Date(current.last_attempt_at ?? current.created_at ?? 0).getTime();
    const nextTime = new Date(operation.last_attempt_at ?? operation.created_at ?? 0).getTime();
    byKey.set(key, nextTime >= currentTime ? operation : current);
  }

  const deduped = [...passthrough, ...byKey.values()].sort(
    (a, b) => new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime(),
  );
  const afterTaskCreates = deduped.filter((item) => item.type === 'create_task' && item.status !== 'synced').length;

  if (__DEV__) {
    if (__DEV__) console.log('[task-sync] queue create_task before/after count', {
      before: beforeTaskCreates,
      after: afterTaskCreates,
    });
  }

  if (deduped.length !== queue.length) {
    await writeSyncQueue(deduped);
  }
  return deduped;
}

async function updateWithOptionalColumnRetry(table, payload, remoteId, userId) {
  let cleanPayload = removeUndefinedFields(normalizePayloadForTable(table, payload));
  const droppedColumns = [];

  for (let attempt = 0; attempt < 32; attempt += 1) {
    const { data, error } = await supabase
      .from(table)
      .update(cleanPayload)
      .eq('id', remoteId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (!error) {
      return { data, error: null, droppedColumns };
    }

    const missing = missingColumnName(error);
    if (!missing || !Object.prototype.hasOwnProperty.call(cleanPayload, missing)) {
      return { data, error, droppedColumns };
    }

    cleanPayload = { ...cleanPayload };
    delete cleanPayload[missing];
    droppedColumns.push(missing);
    if (__DEV__) {
      console.warn('[sync] retrying update without missing column:', {
        table,
        column: missing,
      });
    }
  }

  return {
    data: null,
    error: new Error(`Too many missing columns while syncing ${table}.`),
    droppedColumns,
  };
}

async function remoteRecordExists(table, remoteId, userId) {
  if (!remoteId || !userId) return false;

  const { data, error } = await supabase
    .from(table)
    .select('id')
    .eq('id', remoteId)
    .eq('user_id', userId)
    .maybeSingle();

  if (!error) {
    if (__DEV__ && table === 'rhythms' && !data?.id) {
      if (__DEV__) console.log('[sync] rhythm remote id not found; insert will run');
    }
    return Boolean(data?.id);
  }

  if (__DEV__) {
    console.warn('[sync] remote id check failed; will retry create when safe:', {
      table,
      message: error?.message ?? String(error),
    });
  }
  return false;
}

function shouldRetry(operation) {
  if (operation.status === 'synced' || operation.status === 'processing') {
    return false;
  }

  if (
    operation.entity === 'rhythm' &&
    String(operation.error ?? '').toLowerCase().includes('invalid input syntax for type time')
  ) {
    return true;
  }

  if (!operation.last_attempt_at || operation.status === 'pending') {
    return true;
  }

  const attemptCount = operation.attempt_count ?? 0;
  const delay = Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attemptCount - 1), 15 * 60 * 1000);
  return Date.now() - new Date(operation.last_attempt_at).getTime() >= delay;
}

async function markOperationFailed(operation, error) {
  await updateSyncOperation(operation.id, {
    status: 'failed',
    attempt_count: (operation.attempt_count ?? 0) + 1,
    last_attempt_at: new Date().toISOString(),
    error: error?.message ?? String(error ?? 'Sync failed.'),
  });

  const collectionKey = collectionForEntity(operation.entity);
  if (collectionKey && operation.local_id) {
    await markLocalFailed(collectionKey, operation.local_id, error);
  }
}

async function processRemoteCreate(operation) {
  const collectionKey = collectionForEntity(operation.entity);
  const table = tableForEntity(operation.entity);
  if (!collectionKey || !table) {
    throw new Error(`Unsupported sync entity: ${operation.entity}`);
  }

  const local = await findLocalItem(collectionKey, operation.local_id, operation.payload?.user_id);
  if (!local) {
    await updateSyncOperation(operation.id, { status: 'synced', error: null });
    return;
  }

  if (local.deleted_at && !local.remote_id) {
    await markLocalSynced(collectionKey, local.local_id, null, local.data);
    await updateSyncOperation(operation.id, { status: 'synced', error: null });
    return;
  }

  if (local.remote_id && (await remoteRecordExists(table, local.remote_id, local.user_id))) {
    if (__DEV__ && operation.entity === 'rhythm') {
      if (__DEV__) console.log('[sync] rhythm remote insert skipped; existing remote row found');
    }
    await markLocalSynced(collectionKey, local.local_id, local.remote_id, local.data);
    await updateSyncOperation(operation.id, {
      status: 'synced',
      remote_id: local.remote_id,
      error: null,
    });
    return;
  }

  let payload = stripLocalFields({
    ...operation.payload,
    ...(local.data ?? {}),
  });
  if (!payload.id && local.remote_id) {
    payload.id = local.remote_id;
  }
  if (!payload.created_at && local.created_at) {
    payload.created_at = local.created_at;
  }
  if ((operation.entity === 'task' || operation.entity === 'rhythm') && !payload.id) {
    payload.id = createId();
    await updateSyncOperation(operation.id, {
      payload: { ...(operation.payload ?? {}), id: payload.id },
      remote_id: payload.id,
    });
  }
  payload = normalizePayloadForTable(table, payload);

  if (payload.user_id && payload.created_at) {
    let query = supabase.from(table).select('*').eq('user_id', payload.user_id);
    if (payload.title) {
      query = query.eq('title', payload.title);
    }
    if (payload.event_type) {
      query = query.eq('event_type', payload.event_type);
    }
    if (payload.task_title_normalized) {
      query = query.eq('task_title_normalized', payload.task_title_normalized);
    }
    query = query.eq('created_at', payload.created_at).limit(1);

    const { data: existing, error: existingError } = await query;
    if (!existingError && existing?.[0]?.id) {
      await markLocalSynced(collectionKey, local.local_id, existing[0].id, existing[0]);
      await updateSyncOperation(operation.id, {
        status: 'synced',
        remote_id: existing[0].id,
        last_attempt_at: new Date().toISOString(),
        error: null,
      });
      return;
    }
  }

  if (__DEV__ && operation.entity === 'task') {
    console.log('[task-sync] create upsert start', {
      id: shortSyncId(payload.id ?? local.remote_id ?? operation.remote_id),
      hasPayloadId: Boolean(payload.id),
    });
  }

  const { data, error } = await insertWithOptionalColumnRetry(table, payload);
  if (error) {
    if (__DEV__) {
      console.warn(`[sync] ${operation.entity} upsert failure`, {
        entity: operation.entity,
        source: payload.source ?? null,
        message: error?.message ?? String(error),
      });
      if (operation.entity === 'task') {
        console.warn('[task-sync] immediate remote upsert error code/message', {
          code: error?.code ?? null,
          message: error?.message ?? String(error),
        });
      }
    }
    throw error;
  }

  await markLocalSynced(collectionKey, local.local_id, data.id, data);
  if (__DEV__) {
    if (operation.entity === 'task') {
      console.log('[task-sync] immediate remote upsert success', {
        id: shortSyncId(data.id),
      });
    }
    if (__DEV__) console.log(`[sync] ${operation.entity} upsert success`, {
      source: payload.source ?? null,
    });
  }
  await updateSyncOperation(operation.id, {
    status: 'synced',
    remote_id: data.id,
    last_attempt_at: new Date().toISOString(),
    error: null,
  });
}

async function processRemoteUpdate(operation) {
  const collectionKey = collectionForEntity(operation.entity);
  const table = tableForEntity(operation.entity);
  if (!collectionKey || !table) {
    throw new Error(`Unsupported sync entity: ${operation.entity}`);
  }

  const local = await findLocalItem(collectionKey, operation.local_id, operation.payload?.user_id);
  const remoteId = operation.remote_id ?? local?.remote_id;
  if (!local || !remoteId) {
    await updateSyncOperation(operation.id, {
      status: local ? 'pending' : 'synced',
      error: local ? 'Waiting for remote record.' : null,
    });
    return;
  }

  let payload = stripLocalFields({ ...(operation.payload ?? {}), ...(local.data ?? {}) });
  delete payload.id;
  delete payload.user_id;
  payload = normalizePayloadForTable(table, payload);

  const { data, error } = await updateWithOptionalColumnRetry(table, payload, remoteId, local.user_id);

  if (error) {
    if (__DEV__) {
      console.warn('[sync] remote update failed', {
        entity: operation.entity,
        message: error?.message ?? String(error),
      });
    }
    throw error;
  }

  await markLocalSynced(collectionKey, local.local_id, remoteId, data);
  await updateSyncOperation(operation.id, {
    status: 'synced',
    remote_id: remoteId,
    last_attempt_at: new Date().toISOString(),
    error: null,
  });
}

async function processRemoteDelete(operation) {
  const collectionKey = collectionForEntity(operation.entity);
  const table = tableForEntity(operation.entity);
  if (!collectionKey || !table) {
    throw new Error(`Unsupported sync entity: ${operation.entity}`);
  }

  const local = await findLocalItem(collectionKey, operation.local_id, operation.payload?.user_id);
  const remoteId = operation.remote_id ?? local?.remote_id;
  if (!remoteId || !local) {
    await updateSyncOperation(operation.id, { status: 'synced', error: null });
    return;
  }

  if (operation.entity === 'rhythm' || operation.entity === 'task') {
    const archivePayload =
      operation.entity === 'task'
        ? { status: 'archived', archived_at: local.deleted_at ?? new Date().toISOString() }
        : { status: 'archived' };
    const { error } = await supabase
      .from(table)
      .update(archivePayload)
      .eq('id', remoteId)
      .eq('user_id', local.user_id);

    if (error) {
      throw error;
    }
  } else {
    const { error } = await supabase
      .from(table)
      .delete()
      .eq('id', remoteId)
      .eq('user_id', local.user_id);

    if (error) {
      throw error;
    }
  }

  await markLocalSynced(collectionKey, local.local_id, remoteId, local.data);
  await updateSyncOperation(operation.id, {
    status: 'synced',
    remote_id: remoteId,
    last_attempt_at: new Date().toISOString(),
    error: null,
  });
}

async function processBrainDump(operation) {
  if (operation.local_id) {
    await markLocalSynced(
      LOCAL_COLLECTIONS.brainDumps,
      operation.local_id,
      operation.remote_id ?? null,
      operation.payload,
    );
  }
  await updateSyncOperation(operation.id, {
    status: 'synced',
    last_attempt_at: new Date().toISOString(),
    error: null,
  });
}

async function repairQueuedRhythmOperation(operation) {
  if (operation.entity !== 'rhythm') {
    return operation;
  }

  const repairedPayload = sanitizeRhythmRemotePayload(operation.payload ?? {});
  const changed =
    repairedPayload.preferred_time !== operation.payload?.preferred_time ||
    repairedPayload.scheduled_time !== operation.payload?.scheduled_time;

  if (changed) {
    await updateSyncOperation(operation.id, { payload: repairedPayload });
    if (__DEV__) {
      if (__DEV__) console.log('[sync] repaired queued rhythm timing', {
        preferred_time: repairedPayload.preferred_time,
        hasScheduledTime: Boolean(repairedPayload.scheduled_time),
      });
    }
    return { ...operation, payload: repairedPayload };
  }

  return operation;
}

async function processSyncOperation(operation) {
  operation = await repairQueuedRhythmOperation(operation);
  const now = new Date().toISOString();
  await updateSyncOperation(operation.id, {
    status: 'processing',
    last_attempt_at: now,
  });

  if (operation.type.startsWith('create_') && operation.entity !== 'brain_dump') {
    await processRemoteCreate(operation);
    return;
  }

  if (operation.type.startsWith('update_')) {
    await processRemoteUpdate(operation);
    return;
  }

  if (operation.type.startsWith('delete_')) {
    await processRemoteDelete(operation);
    return;
  }

  if (operation.type === 'create_brain_dump') {
    await processBrainDump(operation);
  }
}

function normalizeCacheEntry(entry) {
  return {
    id: entry.id ?? createId(),
    task_title_normalized: entry.task_title_normalized,
    task_category: entry.task_category ?? null,
    micro_steps: entry.micro_steps ?? entry.steps ?? [],
    generated_by: entry.generated_by ?? null,
    synced: false,
    created_at: entry.created_at ?? new Date().toISOString(),
  };
}

function pruneQueue(queue, keepSyncedEvents = false) {
  const cutoff = Date.now() - SEVEN_DAYS_MS;
  const unsynced = queue.filter((item) => !item.synced);
  const freshSynced = queue
    .filter((item) => item.synced)
    .filter((item) => new Date(item.created_at ?? 0).getTime() >= cutoff)
    .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime());

  return [
    ...unsynced,
    ...(keepSyncedEvents ? freshSynced.slice(0, MAX_SYNCED_EVENTS) : freshSynced),
  ];
}

export async function getEventQueue() {
  return readQueue(EVENT_QUEUE_KEY);
}

export async function getCacheWriteQueue() {
  return readQueue(CACHE_WRITE_QUEUE_KEY);
}

export async function addToEventQueue(event) {
  try {
    const normalized = normalizeEvent(event);
    const local = await saveLocalItem(
      LOCAL_COLLECTIONS.behavioralEvents,
      normalized.user_id,
      normalized,
      {
        local_id: normalized.id,
        prefix: 'event',
      },
    );
    await enqueueSyncOperation({
      type: 'create_behavioral_event',
      entity: 'behavioral_event',
      local_id: local.local_id,
      payload: normalized,
    });

    if (await isOnline()) {
      void processSyncQueue();
    }

    return { ok: true, data: normalized };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] addToEventQueue failed:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Could not queue event.' };
  }
}

export async function addToCacheWriteQueue(entry) {
  try {
    const normalized = normalizeCacheEntry(entry);
    const queue = await getCacheWriteQueue();
    await writeQueue(CACHE_WRITE_QUEUE_KEY, [...queue, normalized]);

    if (await isOnline()) {
      void syncCacheWriteQueue();
    }

    return { ok: true, data: normalized };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] addToCacheWriteQueue failed:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Could not queue cache write.' };
  }
}

export async function syncEventQueue() {
  try {
    if (!(await isOnline())) {
      return { ok: true, synced: 0 };
    }

    const queue = await getEventQueue();
    const unsynced = queue.filter((event) => !event.synced);
    if (unsynced.length === 0) {
      return { ok: true, synced: 0 };
    }

    const rows = unsynced.map((event) => ({ ...event, synced: true }));
    const { error } = await supabase.from('behavioral_events').insert(rows);

    if (error) {
      throw error;
    }

    const syncedIds = new Set(unsynced.map((event) => event.id));
    const nextQueue = queue.map((event) =>
      syncedIds.has(event.id) ? { ...event, synced: true } : event,
    );
    await writeQueue(EVENT_QUEUE_KEY, pruneQueue(nextQueue, true));

    return { ok: true, synced: unsynced.length };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] event queue sync failed:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Event sync failed.' };
  }
}

export async function syncCacheWriteQueue() {
  try {
    if (!(await isOnline())) {
      return { ok: true, synced: 0 };
    }

    const queue = await getCacheWriteQueue();
    const unsynced = queue.filter((entry) => !entry.synced);
    if (unsynced.length === 0) {
      return { ok: true, synced: 0 };
    }

    const rows = unsynced.map((entry) => ({
      user_id: entry.user_id ?? null,
      scope: entry.scope ?? 'user',
      task_title_normalized: entry.task_title_normalized,
      task_family: entry.task_family ?? entry.task_title_normalized ?? 'generic_task',
      task_category: entry.task_category,
      category: entry.category ?? entry.task_category ?? null,
      context_bucket: entry.context_bucket ?? {},
      prompt_version: entry.prompt_version,
      variant_type: entry.variant_type ?? 'default',
      micro_steps: entry.micro_steps,
      steps: entry.steps ?? entry.micro_steps,
      generated_by: entry.generated_by,
      source: entry.source ?? entry.generated_by ?? 'ai',
      shown_count: entry.shown_count ?? 0,
      used_count: entry.used_count ?? 0,
      created_at: entry.created_at,
      updated_at: new Date().toISOString(),
    }));

    const { error } = await supabase
      .from('breakdown_cache')
      .upsert(rows, {
        onConflict: 'prompt_version,scope,user_id,task_family,variant_type,task_title_normalized',
        ignoreDuplicates: true,
      });

    if (error) {
      throw error;
    }

    const syncedIds = new Set(unsynced.map((entry) => entry.id));
    const nextQueue = queue.map((entry) =>
      syncedIds.has(entry.id) ? { ...entry, synced: true } : entry,
    );
    await writeQueue(CACHE_WRITE_QUEUE_KEY, pruneQueue(nextQueue, false));

    return { ok: true, synced: unsynced.length };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] cache write sync failed:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Cache write sync failed.' };
  }
}

export async function pruneQueues() {
  try {
    const [events, cacheWrites] = await Promise.all([getEventQueue(), getCacheWriteQueue()]);
    await Promise.all([
      writeQueue(EVENT_QUEUE_KEY, pruneQueue(events, true)),
      writeQueue(CACHE_WRITE_QUEUE_KEY, pruneQueue(cacheWrites, false)),
    ]);
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] pruneQueues failed:', error?.message ?? error);
    }
  }
}

async function processSyncQueueInternal() {
  try {
    if (!(await isOnline())) {
      return { ok: true, synced: 0 };
    }

    const queue = await dedupePendingCreateOperations(await getSyncQueue());
    const pending = queue.filter(shouldRetry).sort((a, b) => {
      return new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime();
    });

    let synced = 0;
    for (const operation of pending) {
      try {
        await processSyncOperation(operation);
        synced += 1;
      } catch (error) {
        if (__DEV__) {
          console.warn('[sync] operation failed:', operation.type, error?.message ?? error);
        }
        await markOperationFailed(operation, error);
      }
    }

    return { ok: true, synced };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] queue failed:', error?.message ?? error);
    }
    return { ok: false, message: 'Sync is paused. Changes are saved on this device.' };
  }
}

export async function processSyncQueue() {
  if (syncQueuePromise) {
    return syncQueuePromise;
  }

  syncQueuePromise = processSyncQueueInternal().finally(() => {
    syncQueuePromise = null;
  });
  return syncQueuePromise;
}

export async function pruneSyncQueue() {
  const queue = await getSyncQueue();
  const cutoff = Date.now() - SEVEN_DAYS_MS;
  const nextQueue = queue.filter((item) => {
    if (item.status !== 'synced') {
      return true;
    }
    return new Date(item.created_at ?? 0).getTime() >= cutoff;
  });
  await writeSyncQueue(nextQueue);
}

function remoteIsNewer(remote, local) {
  const remoteUpdated = new Date(remote?.updated_at ?? remote?.created_at ?? 0).getTime();
  const localData = materializeLocalItem(local);
  const localUpdated = new Date(localData?.updated_at ?? local?.updated_at ?? localData?.created_at ?? 0).getTime();
  return remoteUpdated > localUpdated;
}

async function restoreCollectionFromSupabase({ userId, table, collectionKey, prefix }) {
  const localItems = await getLocalItems(collectionKey, userId, { includeDeleted: true });
  const { data, error } = await supabase.from(table).select('*').eq('user_id', userId);
  if (error) {
    throw error;
  }

  const localByRemote = new Map(
    localItems
      .filter((item) => item.remote_id || item.data?.id)
      .map((item) => [item.remote_id ?? item.data?.id, item]),
  );
  let restored = 0;

  for (const remote of data ?? []) {
    const local = localByRemote.get(remote.id);
    const localPending = local && local.sync_status !== 'synced';
    if (localPending) {
      continue;
    }

    if (!local || remoteIsNewer(remote, local)) {
      await saveLocalItem(collectionKey, userId, remote, {
        local_id: local?.local_id ?? remote.id,
        remote_id: remote.id,
        sync_status: 'synced',
        prefix,
      });
      restored += 1;
    }
  }

  return {
    localCount: localItems.filter((item) => !item.deleted_at).length,
    remoteCount: data?.length ?? 0,
    restored,
  };
}

async function requeuePendingLocalOperations({ userId, collectionKey, entity }) {
  const localItems = await getLocalItems(collectionKey, userId, { includeDeleted: true });
  const queue = await getSyncQueue();
  const table = tableForEntity(entity);
  let queued = 0;

  for (const local of localItems) {
    if (local.sync_status === 'synced') {
      continue;
    }

    const hasPendingOperation = queue.some(
      (operation) =>
        operation.entity === entity &&
        operation.status !== 'synced' &&
        (operation.local_id === local.local_id ||
          (local.remote_id && operation.remote_id === local.remote_id)),
    );
    if (hasPendingOperation) {
      continue;
    }

    let type = `create_${entity}`;
    if (local.deleted_at) {
      type = `delete_${entity}`;
    } else if (local.remote_id && table && (await remoteRecordExists(table, local.remote_id, userId))) {
      type = `update_${entity}`;
    }

    await enqueueSyncOperation({
      type,
      entity,
      local_id: local.local_id,
      remote_id: local.remote_id ?? null,
      payload: local.data ?? {},
    });
    queued += 1;
  }

  return queued;
}

export async function restoreCloudData(userId) {
  if (!userId) return { ok: false, message: 'Missing user id.' };

  try {
    const [tasks, rhythms] = await Promise.all([
      restoreCollectionFromSupabase({
        userId,
        table: 'tasks',
        collectionKey: LOCAL_COLLECTIONS.tasks,
        prefix: 'task',
      }),
      restoreCollectionFromSupabase({
        userId,
        table: 'rhythms',
        collectionKey: LOCAL_COLLECTIONS.rhythms,
        prefix: 'rhythm',
      }),
    ]);

    if (__DEV__) {
      console.log('[sync] restore summary', {
        hasUserId: Boolean(userId),
        localTasks: tasks.localCount,
        remoteTasks: tasks.remoteCount,
        restoredTasks: tasks.restored,
        localRhythms: rhythms.localCount,
        remoteRhythms: rhythms.remoteCount,
        restoredRhythms: rhythms.restored,
      });
    }

    const restoredRhythmItems = (await getLocalItems(LOCAL_COLLECTIONS.rhythms, userId)).map(materializeLocalItem);
    void ensureProgressForAllRhythms(userId, restoredRhythmItems);
    void restoreGlobalProgress(userId);

    const [queuedTasks, queuedRhythms] = await Promise.all([
      requeuePendingLocalOperations({
        userId,
        collectionKey: LOCAL_COLLECTIONS.tasks,
        entity: 'task',
      }),
      requeuePendingLocalOperations({
        userId,
        collectionKey: LOCAL_COLLECTIONS.rhythms,
        entity: 'rhythm',
      }),
    ]);

    if (__DEV__) {
      console.log('[sync] requeue summary', {
        taskCreates: queuedTasks,
        rhythmCreates: queuedRhythms,
      });
    }

    void processSyncQueue();

    return { ok: true, tasks, rhythms };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] restore cloud data failed:', error?.message ?? error);
    }
    return { ok: false, message: 'Could not restore cloud data.' };
  }
}

async function runSync() {
  try {
    const [events, cache, queue] = await Promise.all([syncEventQueue(), syncCacheWriteQueue(), processSyncQueue()]);
    await pruneSyncQueue();
    await pruneQueues();
    const ok = events.ok !== false && cache.ok !== false && queue.ok !== false;
    const syncStatus = await import('./syncStatus').catch(() => null);
    if (ok) {
      await syncStatus?.clearSyncError?.();
      await syncStatus?.setLastSyncAt?.(new Date());
    } else {
      await syncStatus?.setSyncError?.('sync_failed');
    }
    return { ok, synced: Number(events.synced ?? 0) + Number(cache.synced ?? 0) + Number(queue.synced ?? 0) };
  } catch (error) {
    const syncStatus = await import('./syncStatus').catch(() => null);
    await syncStatus?.setSyncError?.('sync_failed');
    if (__DEV__) {
      console.warn('[sync] runSync failed:', error?.message ?? error);
    }
    return { ok: false, synced: 0 };
  }
}

function shouldSkipBackgroundRegistration() {
  if (Platform.OS === 'web') {
    return true;
  }
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

async function registerBackgroundSyncTask() {
  if (shouldSkipBackgroundRegistration()) {
    return;
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');

    if (!taskDefined) {
      TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
        await runSync();
        return BackgroundFetch.BackgroundFetchResult.NewData;
      });
      taskDefined = true;
    }

    const status = await BackgroundFetch.getStatusAsync();
    if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
      return;
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    if (isRegistered) {
      return;
    }

    await BackgroundFetch.registerTaskAsync(BACKGROUND_SYNC_TASK, {
      minimumInterval: 60 * 15,
      stopOnTerminate: false,
      startOnBoot: true,
    });
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync] background registration skipped:', error?.message ?? error);
    }
  }
}

export function initSyncListeners() {
  if (listenersInitialized) {
    return;
  }

  listenersInitialized = true;
  unsubscribeNetInfo = NetInfo.addEventListener((state) => {
    if (isOnlineState(state) && Date.now() - lastReconnectSyncAt > 60 * 1000) {
      lastReconnectSyncAt = Date.now();
      void runSync();
    }
  });

  void runSync();
  void import('./cachePrewarm').then(({ prewarmBreakdownCache }) =>
    prewarmBreakdownCache({ source: 'app_open' }),
  ).catch(() => {});
}

export function cleanupSyncListeners() {
  if (unsubscribeNetInfo) {
    unsubscribeNetInfo();
    unsubscribeNetInfo = null;
  }
  listenersInitialized = false;
}
