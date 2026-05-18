import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';

import { supabase } from './supabase';

const EVENT_QUEUE_KEY = 'event_queue';

function createEventId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeEvent(eventType, data = {}, userId) {
  const now = new Date();

  return {
    id: createEventId(),
    user_id: userId,
    event_type: eventType,
    task_id: data.task_id ?? data.taskId ?? null,
    task_category: data.task_category ?? data.taskCategory ?? null,
    hour_of_day: data.hour_of_day ?? now.getHours(),
    day_of_week: data.day_of_week ?? now.getDay(),
    momentum_at_event: data.momentum_at_event ?? data.momentum ?? null,
    consecutive_skips_at_event: data.consecutive_skips_at_event ?? data.consecutiveSkips ?? null,
    session_duration_at_event: data.session_duration_at_event ?? data.sessionDuration ?? null,
    difficulty_level: data.difficulty_level ?? data.difficultyLevel ?? null,
    synced: false,
    created_at: data.created_at ?? now.toISOString(),
  };
}

export async function getLocalQueue() {
  try {
    const raw = await AsyncStorage.getItem(EVENT_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (__DEV__) {
      console.warn('[events] failed to read local queue:', error);
    }
    return [];
  }
}

async function saveLocalQueue(queue) {
  await AsyncStorage.setItem(EVENT_QUEUE_KEY, JSON.stringify(queue));
}

export async function syncEventQueue() {
  const queue = await getLocalQueue();
  const unsynced = queue.filter((event) => !event.synced);

  if (unsynced.length === 0) {
    return { ok: true, synced: 0 };
  }

  const rows = unsynced.map((event) => ({ ...event, synced: true }));
  const { error } = await supabase.from('behavioral_events').insert(rows);

  if (error) {
    if (__DEV__) {
      console.warn('[events] sync failed:', error.message ?? error);
    }
    return { ok: false, message: error.message };
  }

  const syncedIds = new Set(unsynced.map((event) => event.id));
  const nextQueue = queue.map((event) =>
    syncedIds.has(event.id) ? { ...event, synced: true } : event,
  );

  await saveLocalQueue(nextQueue);
  return { ok: true, synced: unsynced.length };
}

export async function trackEvent(eventType, data = {}, userId) {
  if (!userId) {
    return { ok: false, message: 'Missing user id.' };
  }

  const event = normalizeEvent(eventType, data, userId);
  const queue = await getLocalQueue();
  await saveLocalQueue([...queue, event]);

  await syncEventQueue();
  return { ok: true, data: event };
}
