import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { supabase } from './supabase';

export const EVENT_QUEUE_KEY = 'event_queue';
export const CACHE_WRITE_QUEUE_KEY = 'cache_write_queue';
const BACKGROUND_SYNC_TASK = 'drome-offline-sync';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SYNCED_EVENTS = 100;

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
    const queue = await getEventQueue();
    await writeQueue(EVENT_QUEUE_KEY, [...queue, normalized]);

    if (await isOnline()) {
      void syncEventQueue();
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
      task_title_normalized: entry.task_title_normalized,
      task_category: entry.task_category,
      micro_steps: entry.micro_steps,
      generated_by: entry.generated_by,
      created_at: entry.created_at,
    }));

    const { error } = await supabase
      .from('breakdown_cache')
      .upsert(rows, { onConflict: 'task_category,task_title_normalized', ignoreDuplicates: true });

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

async function runSync() {
  await Promise.all([syncEventQueue(), syncCacheWriteQueue()]);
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
