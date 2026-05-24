import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { supabase } from './supabase';
import { trackWorkActivity } from './workPeriods';

const ACTIVE_FLOW_STATE_KEY = 'drome_active_flow_state';
const RECENT_FLOW_STATES_KEY = 'drome_recent_flow_states';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;

let startFlowStatePromise = null;
const endingIds = new Set();

function createUuid() {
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

async function readJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJson(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

async function getCurrentUserId() {
  const { data } = await supabase.auth.getUser();
  return data?.user?.id ?? null;
}

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

function minutesBetween(start, end) {
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.floor((endMs - startMs) / 60000));
}

function durationBucket(minutes) {
  const value = Number(minutes ?? 0);
  if (value < 1) return 'under_1m';
  if (value < 5) return '1_4m';
  if (value < 15) return '5_14m';
  if (value < 30) return '15_29m';
  if (value < 60) return '30_59m';
  return '60m_plus';
}

function cleanLabel(value) {
  return String(value ?? '').trim() || null;
}

function normalizeTimerMode(value) {
  return ['open_ended', 'pomodoro', 'deep_flow', 'custom'].includes(String(value))
    ? String(value)
    : 'open_ended';
}

function nullablePositiveInteger(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function nullableNonNegativeInteger(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeRecord(record = {}) {
  const now = new Date().toISOString();
  const id = UUID_PATTERN.test(String(record.id ?? '')) ? record.id : createUuid();
  const timerMode = normalizeTimerMode(record.timer_mode ?? record.timerMode);
  return {
    id,
    user_id: record.user_id,
    task_id: UUID_PATTERN.test(String(record.task_id ?? record.taskId ?? '')) ? record.task_id ?? record.taskId : null,
    focus_label: cleanLabel(record.focus_label ?? record.focusLabel),
    display_label: cleanLabel(record.display_label ?? record.displayLabel ?? record.focus_label ?? record.focusLabel),
    started_at: record.started_at ?? now,
    ended_at: record.ended_at ?? null,
    duration_minutes: record.duration_minutes ?? null,
    completed_task: record.completed_task === true,
    sound_choice: record.sound_choice ?? record.soundChoice ?? 'none',
    timer_mode: timerMode,
    flow_block_minutes: timerMode === 'open_ended'
      ? null
      : nullablePositiveInteger(record.flow_block_minutes ?? record.flowBlockMinutes),
    break_minutes: timerMode === 'open_ended'
      ? null
      : nullableNonNegativeInteger(record.break_minutes ?? record.breakMinutes),
    rounds: timerMode === 'open_ended'
      ? null
      : nullablePositiveInteger(record.rounds),
    planned_total_minutes: timerMode === 'open_ended'
      ? null
      : nullablePositiveInteger(record.planned_total_minutes ?? record.plannedTotalMinutes),
    source: record.source ?? 'solo',
    created_at: record.created_at ?? now,
    updated_at: record.updated_at ?? now,
  };
}

function remoteStartPayload(record) {
  return {
    id: record.id,
    user_id: record.user_id,
    task_id: record.task_id,
    focus_label: record.focus_label,
    started_at: record.started_at,
    ended_at: null,
    duration_minutes: null,
    completed_task: false,
    sound_choice: record.sound_choice,
    timer_mode: record.timer_mode,
    flow_block_minutes: record.flow_block_minutes,
    break_minutes: record.break_minutes,
    rounds: record.rounds,
    planned_total_minutes: record.planned_total_minutes,
    source: record.source,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

async function saveRecent(record) {
  const recent = await readJson(RECENT_FLOW_STATES_KEY, []);
  const next = [record, ...recent.filter((item) => item?.id !== record.id)].slice(0, 30);
  await writeJson(RECENT_FLOW_STATES_KEY, next);
}

async function getStoredFlowStateById(flowStateId) {
  const active = await readJson(ACTIVE_FLOW_STATE_KEY, null);
  if (active?.id === flowStateId) return active;
  const recent = await readJson(RECENT_FLOW_STATES_KEY, []);
  return recent.find((item) => item?.id === flowStateId) ?? null;
}

export function createFlowStateRecord({
  userId,
  taskId = null,
  focusLabel = null,
  soundChoice = 'none',
  displayLabel = null,
  timerMode = 'open_ended',
  flowBlockMinutes = null,
  breakMinutes = null,
  rounds = null,
  plannedTotalMinutes = null,
} = {}) {
  const id = createUuid();
  const now = new Date().toISOString();
  return normalizeRecord({
    id,
    user_id: userId,
    task_id: taskId,
    focus_label: taskId ? null : focusLabel,
    display_label: displayLabel ?? focusLabel,
    started_at: now,
    ended_at: null,
    duration_minutes: null,
    completed_task: false,
    sound_choice: soundChoice,
    timer_mode: timerMode,
    flow_block_minutes: flowBlockMinutes,
    break_minutes: breakMinutes,
    rounds,
    planned_total_minutes: plannedTotalMinutes,
    source: 'solo',
    created_at: now,
    updated_at: now,
  });
}

export async function getActiveFlowState() {
  const active = await readJson(ACTIVE_FLOW_STATE_KEY, null);
  return active?.ended_at ? null : active;
}

export async function clearActiveFlowState() {
  await AsyncStorage.removeItem(ACTIVE_FLOW_STATE_KEY);
}

export async function syncFlowStateStart(record) {
  if (!record?.id || !record?.user_id || !(await isOnline())) return { ok: false, queued: true };
  if (__DEV__) console.log('[flow-state] start upsert id', record.id);
  const { data, error } = await supabase
    .from('flow_states')
    .upsert(remoteStartPayload(record), { onConflict: 'id' })
    .select('id')
    .single();
  if (error) {
    if (__DEV__) console.warn('[flow-state] start upsert error code/message', { code: error.code, message: error.message });
    return { ok: false, error };
  }
  if (__DEV__) console.log('[flow-state] start upsert success id', data?.id);
  return { ok: true, data };
}

export async function syncFlowStateEnd(record) {
  if (!record?.id || !record?.user_id || !(await isOnline())) return { ok: false, queued: true };
  console.log('[flow-state] remote update start id', record.id);
  const updatePayload = {
    ended_at: record.ended_at,
    duration_minutes: record.duration_minutes,
    completed_task: record.completed_task,
    updated_at: record.updated_at,
  };
  const { data, error } = await supabase
    .from('flow_states')
    .update(updatePayload)
    .eq('id', record.id)
    .eq('user_id', record.user_id)
    .select('id, ended_at, duration_minutes')
    .single();

  if (error) {
    console.warn('[flow-state] remote update error', { code: error?.code, message: error?.message });
    return { ok: false, error };
  }

  console.log('[flow-state] remote update success id', data?.id);
  return { ok: true, data };
}

export async function startFlowState({
  taskId = null,
  focusLabel = null,
  displayLabel = null,
  soundChoice = 'none',
  timerMode = 'open_ended',
  flowBlockMinutes = null,
  breakMinutes = null,
  rounds = null,
  plannedTotalMinutes = null,
} = {}) {
  if (__DEV__) console.log('[flow-state] startFlowState called');
  if (startFlowStatePromise) {
    if (__DEV__) console.log('[flow-state] duplicate start blocked');
    return startFlowStatePromise;
  }

  startFlowStatePromise = (async () => {
    const existing = await getActiveFlowState();
    if (__DEV__) console.log('[flow-state] active existing', Boolean(existing));
    if (existing) {
      if (__DEV__) console.log('[flow-state] existing active returned');
      return existing;
    }

    const userId = await getCurrentUserId();
    if (!userId) throw new Error('Missing user id.');
    const record = createFlowStateRecord({
      userId,
      taskId,
      focusLabel,
      displayLabel,
      soundChoice,
      timerMode,
      flowBlockMinutes,
      breakMinutes,
      rounds,
      plannedTotalMinutes,
    });
    if (__DEV__) console.log('[flow-state] generated id', record.id);
    await writeJson(ACTIVE_FLOW_STATE_KEY, record);
    if (__DEV__) console.log('[flow-state] saved active id', record.id);
    console.log('[flow-state] active started id', record.id);
    await saveRecent(record);
    void syncFlowStateStart(record);
    void trackWorkActivity('flow_state_started', { userId });
    trackEvent('flow_state_started', {
      source: 'floating_action_menu',
      has_task: Boolean(taskId),
      has_focus_label: Boolean(focusLabel && !taskId),
      sound_choice: record.sound_choice,
      timer_mode: record.timer_mode,
      mode: 'solo',
    });
    return record;
  })();

  try {
    return await startFlowStatePromise;
  } finally {
    startFlowStatePromise = null;
  }
}

export async function endFlowState(flowStateId, options = {}) {
  console.log('[flow-state] endFlowState called id', flowStateId);
  if (!flowStateId) {
    console.warn('[flow-state] end blocked missing id');
    return { success: false, error: 'missing_id' };
  }
  if (endingIds.has(flowStateId)) {
    if (__DEV__) console.log('[flow-state] duplicate end blocked');
    return getActiveFlowState();
  }
  endingIds.add(flowStateId);
  try {
    const active = await getStoredFlowStateById(flowStateId);
    if (active?.ended_at) {
      if (__DEV__) console.log('[flow-state] duplicate end blocked');
      return active;
    }
    const userId = active?.user_id ?? (await getCurrentUserId());
    if (!userId) {
      console.warn('[flow-state] remote update error', { code: 'missing_user', message: 'Missing user id for Flow State end.' });
      return { success: false, error: 'missing_user' };
    }
    const endedAt = new Date().toISOString();
    const ended = {
      ...(active ?? {}),
      id: flowStateId,
      user_id: userId,
      ended_at: endedAt,
      duration_minutes: active?.started_at ? minutesBetween(active.started_at, endedAt) : options.durationMinutes ?? null,
      completed_task: options.completedTask === true || active?.completed_task === true,
      updated_at: endedAt,
    };
    if (active?.id === flowStateId) {
      await writeJson(ACTIVE_FLOW_STATE_KEY, ended);
    }
    await saveRecent(ended);
    await syncFlowStateEnd(ended);
    void trackWorkActivity('flow_state_ended', { userId: ended.user_id });
    trackEvent('flow_state_ended', {
      duration_bucket: durationBucket(ended.duration_minutes),
      completed_task: ended.completed_task,
      sound_choice: ended.sound_choice,
      mode: 'solo',
    });
    return ended;
  } finally {
    endingIds.delete(flowStateId);
  }
}

export async function getFlowStateStats(userId) {
  if (!userId) return { flow_state_count: 0, duration_minutes: 0 };
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const localRecent = await readJson(RECENT_FLOW_STATES_KEY, []);
  let rows = localRecent.filter((item) => item?.user_id === userId && item.started_at >= since);

  if (await isOnline()) {
    const { data, error } = await supabase
      .from('flow_states')
      .select('id, started_at, duration_minutes')
      .eq('user_id', userId)
      .gte('started_at', since);
    if (!error && Array.isArray(data)) rows = data;
  }

  return rows.reduce(
    (stats, item) => ({
      flow_state_count: stats.flow_state_count + 1,
      duration_minutes: stats.duration_minutes + Number(item.duration_minutes ?? 0),
    }),
    { flow_state_count: 0, duration_minutes: 0 },
  );
}
