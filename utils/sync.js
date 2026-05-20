import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import {
  LOCAL_COLLECTIONS,
  enqueueSyncOperation,
  findLocalItem,
  getSyncQueue,
  markLocalFailed,
  markLocalSynced,
  saveLocalItem,
  updateSyncOperation,
  writeSyncQueue,
} from './localStore';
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

function createId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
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
  return {
    id: event.id ?? createId(),
    event_type: event.event_type ?? event.eventType,
    task_id: event.task_id ?? event.taskId ?? null,
    user_id: event.user_id ?? event.userId,
    hour_of_day: event.hour_of_day ?? now.getHours(),
    day_of_week: event.day_of_week ?? now.getDay(),
    momentum_at_event: event.momentum_at_event ?? event.momentum ?? null,
    consecutive_skips_at_event:
      event.consecutive_skips_at_event ?? event.consecutiveSkips ?? null,
    session_duration_at_event:
      event.session_duration_at_event ?? event.sessionDuration ?? null,
    difficulty_level: event.difficulty_level ?? event.difficultyLevel ?? null,
    synced: false,
    created_at: event.created_at ?? now.toISOString(),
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

function shouldRetry(operation) {
  if (operation.status === 'synced' || operation.status === 'processing') {
    return false;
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

  if (local.remote_id) {
    await updateSyncOperation(operation.id, {
      status: 'synced',
      remote_id: local.remote_id,
      error: null,
    });
    return;
  }

  const payload = stripLocalFields({
    ...operation.payload,
    ...(local.data ?? {}),
    id: undefined,
  });
  delete payload.id;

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

  const { data, error } = await supabase.from(table).insert(payload).select('*').single();
  if (error) {
    throw error;
  }

  await markLocalSynced(collectionKey, local.local_id, data.id, data);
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

  const payload = stripLocalFields({ ...(local.data ?? {}), ...(operation.payload ?? {}) });
  delete payload.id;
  delete payload.user_id;

  const { data, error } = await supabase
    .from(table)
    .update(payload)
    .eq('id', remoteId)
    .eq('user_id', local.user_id)
    .select('*')
    .single();

  if (error) {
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

async function processSyncOperation(operation) {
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

export async function processSyncQueue() {
  try {
    if (!(await isOnline())) {
      return { ok: true, synced: 0 };
    }

    const queue = await getSyncQueue();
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

async function runSync() {
  await Promise.all([syncEventQueue(), syncCacheWriteQueue(), processSyncQueue()]);
  await pruneSyncQueue();
  await pruneQueues();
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
    if (isOnlineState(state)) {
      void runSync();
    }
  });

  void registerBackgroundSyncTask();
  void runSync();
}

export function cleanupSyncListeners() {
  if (unsubscribeNetInfo) {
    unsubscribeNetInfo();
    unsubscribeNetInfo = null;
  }
  listenersInitialized = false;
}
