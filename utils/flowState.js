import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';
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

export function formatDuration(minutes) {
  const value = Number(minutes ?? 0);
  if (value < 1) return '<1 min';
  const hours = Math.floor(value / 60);
  const remainder = Math.round(value % 60);
  if (!hours) return `${Math.round(value)} min`;
  if (!remainder) return `${hours}h`;
  return `${hours}h ${remainder}m`;
}

export function formatDurationFromSeconds(seconds) {
  return formatDuration(Math.floor(Number(seconds ?? 0) / 60));
}

export function formatTimerMode(timerMode) {
  if (timerMode === 'pomodoro') return 'Pomodoro';
  if (timerMode === 'deep_flow') return 'Deep Flow';
  if (timerMode === 'custom') return 'Custom';
  return 'Open-ended';
}

function cleanLabel(value) {
  return String(value ?? '').trim() || null;
}

function normalizeTimerMode(value) {
  return ['open_ended', 'pomodoro', 'deep_flow', 'custom'].includes(String(value))
    ? String(value)
    : 'open_ended';
}

function normalizePhase(value) {
  return ['flow', 'break', 'complete'].includes(String(value)) ? String(value) : 'flow';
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
  const currentPhase = normalizePhase(record.current_phase ?? record.currentPhase);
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
    current_round: nullablePositiveInteger(record.current_round ?? record.currentRound) ?? 1,
    current_phase: currentPhase,
    actual_flow_minutes: nullableNonNegativeInteger(record.actual_flow_minutes ?? record.actualFlowMinutes) ?? 0,
    actual_break_minutes: nullableNonNegativeInteger(record.actual_break_minutes ?? record.actualBreakMinutes) ?? 0,
    completed_rounds: nullableNonNegativeInteger(record.completed_rounds ?? record.completedRounds) ?? 0,
    phase_started_at: record.phase_started_at ?? record.phaseStartedAt ?? record.started_at ?? now,
    ended_reason: record.ended_reason ?? record.endedReason ?? null,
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
    current_round: record.current_round,
    current_phase: record.current_phase,
    actual_flow_minutes: record.actual_flow_minutes,
    actual_break_minutes: record.actual_break_minutes,
    completed_rounds: record.completed_rounds,
    phase_started_at: record.phase_started_at,
    ended_reason: null,
    source: record.source,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

function stripPhaseRuntimeFields(payload) {
  const {
    current_round,
    current_phase,
    actual_flow_minutes,
    actual_break_minutes,
    completed_rounds,
    phase_started_at,
    ended_reason,
    ...rest
  } = payload;
  return rest;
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
  currentRound = 1,
  currentPhase = 'flow',
  phaseStartedAt = null,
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
    current_round: currentRound,
    current_phase: currentPhase,
    actual_flow_minutes: 0,
    actual_break_minutes: 0,
    completed_rounds: 0,
    phase_started_at: phaseStartedAt ?? now,
    ended_reason: null,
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

export async function saveActiveFlowState(record) {
  if (!record?.id || record?.ended_at) {
    return null;
  }
  const normalized = normalizeRecord({ ...record, updated_at: new Date().toISOString() });
  await writeJson(ACTIVE_FLOW_STATE_KEY, normalized);
  await saveRecent(normalized);
  return normalized;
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
    if (error.code === '42703') {
      const fallback = stripPhaseRuntimeFields(remoteStartPayload(record));
      const retry = await supabase
        .from('flow_states')
        .upsert(fallback, { onConflict: 'id' })
        .select('id')
        .single();
      if (!retry.error) {
        if (__DEV__) console.log('[flow-state] start upsert success id', retry.data?.id);
        return { ok: true, data: retry.data };
      }
    }
    if (__DEV__) console.warn('[flow-state] start upsert error code/message', { code: error.code, message: error.message });
    return { ok: false, error };
  }
  if (__DEV__) console.log('[flow-state] start upsert success id', data?.id);
  return { ok: true, data };
}

export async function syncFlowStateEnd(record) {
  if (!record?.id || !record?.user_id || !(await isOnline())) return { ok: false, queued: true };
  if (__DEV__) console.log('[flow-state] remote update start id', record.id);
  const updatePayload = {
    ended_at: record.ended_at,
    duration_minutes: record.duration_minutes,
    completed_task: record.completed_task,
    current_round: record.current_round,
    current_phase: record.current_phase,
    actual_flow_minutes: record.actual_flow_minutes,
    actual_break_minutes: record.actual_break_minutes,
    completed_rounds: record.completed_rounds,
    phase_started_at: record.phase_started_at,
    ended_reason: record.ended_reason,
    updated_at: record.updated_at,
  };
  const { data, error } = await supabase
    .from('flow_states')
    .update(updatePayload)
    .eq('id', record.id)
    .eq('user_id', record.user_id)
    .select('id, ended_at, duration_minutes, ended_reason')
    .single();

  if (error) {
    if (error.code === '42703') {
      const fallbackPayload = stripPhaseRuntimeFields(updatePayload);
      const retry = await supabase
        .from('flow_states')
        .update(fallbackPayload)
        .eq('id', record.id)
        .eq('user_id', record.user_id)
        .select('id, ended_at, duration_minutes')
        .single();
      if (!retry.error) {
        if (__DEV__) console.log('[flow-state] remote update success id', retry.data?.id);
        return { ok: true, data: retry.data };
      }
    }
    console.warn('[flow-state] remote update error', { code: error?.code, message: error?.message });
    return { ok: false, error };
  }

  if (__DEV__) console.log('[flow-state] remote update success id', data?.id);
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
      currentRound: 1,
      currentPhase: 'flow',
    });
    if (__DEV__) console.log('[flow-state] generated id', record.id);
    await writeJson(ACTIVE_FLOW_STATE_KEY, record);
    if (__DEV__) console.log('[flow-state] saved active id', record.id);
    if (__DEV__) console.log('[flow-state] active started id', record.id);
    await saveRecent(record);
    void syncFlowStateStart(record);
    void trackWorkActivity('flow_state_started', { userId });
    void trackBehavioralEvent('flow_state_started', {
      userId,
      flow_state_id: record.id,
      task_id: taskId,
      source: 'solo',
      metadata: {
        has_task: Boolean(taskId),
        sound_choice: record.sound_choice,
        timer_mode: record.timer_mode,
      },
    });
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
  if (__DEV__) console.log('[flow-state] endFlowState called id', flowStateId);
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
      current_round: nullablePositiveInteger(options.currentRound) ?? active?.current_round ?? 1,
      current_phase: normalizePhase(options.currentPhase ?? active?.current_phase ?? 'flow'),
      actual_flow_minutes: nullableNonNegativeInteger(options.actualFlowMinutes) ?? active?.actual_flow_minutes ?? 0,
      actual_break_minutes: nullableNonNegativeInteger(options.actualBreakMinutes) ?? active?.actual_break_minutes ?? 0,
      completed_rounds: nullableNonNegativeInteger(options.completedRounds) ?? active?.completed_rounds ?? 0,
      phase_started_at: options.phaseStartedAt ?? active?.phase_started_at ?? active?.started_at ?? endedAt,
      ended_reason: options.endedReason ?? active?.ended_reason ?? 'manual',
      updated_at: endedAt,
    };
    if (active?.id === flowStateId) {
      await writeJson(ACTIVE_FLOW_STATE_KEY, ended);
    }
    await saveRecent(ended);
    await syncFlowStateEnd(ended);
    void trackWorkActivity('flow_state_ended', { userId: ended.user_id });
    void trackBehavioralEvent('flow_state_completed', {
      userId: ended.user_id,
      flow_state_id: ended.id,
      task_id: ended.task_id,
      source: 'solo',
      metadata: {
        duration_bucket: durationBucket(ended.duration_minutes),
        completed_task: ended.completed_task,
        timer_mode: ended.timer_mode,
        ended_reason: ended.ended_reason,
      },
    });
    trackEvent('flow_state_ended', {
      duration_bucket: durationBucket(ended.duration_minutes),
      completed_task: ended.completed_task,
      sound_choice: ended.sound_choice,
      timer_mode: ended.timer_mode,
      completed_rounds_bucket: String(Math.min(Number(ended.completed_rounds ?? 0), 5)),
      ended_reason: ended.ended_reason,
      mode: 'solo',
    });
    return ended;
  } finally {
    endingIds.delete(flowStateId);
  }
}

export async function getFlowStateStats(userId) {
  const emptyStats = {
    flow_state_count_7d: 0,
    flow_state_minutes_7d: 0,
    average_flow_state_minutes: 0,
    completed_flow_states_7d: 0,
    completed_rounds_7d: 0,
  };
  if (!userId) return emptyStats;
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const localRecent = await readJson(RECENT_FLOW_STATES_KEY, []);
  let rows = localRecent.filter(
    (item) =>
      item?.user_id === userId &&
      item.started_at >= since &&
      (item.ended_at || item.duration_minutes != null),
  );

  if (await isOnline()) {
    const { data, error } = await supabase
      .from('flow_states')
      .select('id, started_at, ended_at, duration_minutes, completed_rounds, ended_reason')
      .eq('user_id', userId)
      .gte('started_at', since);
    if (!error && Array.isArray(data)) {
      rows = data;
    } else if (error?.code === '42703') {
      const fallback = await supabase
        .from('flow_states')
        .select('id, started_at, ended_at, duration_minutes')
        .eq('user_id', userId)
        .gte('started_at', since);
      if (!fallback.error && Array.isArray(fallback.data)) rows = fallback.data;
    }
  }

  const endedRows = rows.filter((item) => item?.ended_at || item?.duration_minutes != null);
  const totals = endedRows.reduce(
    (stats, item) => {
      const minutes = Number(item.duration_minutes ?? 0);
      const completed = item.ended_reason === 'completed';
      return {
        flow_state_count_7d: stats.flow_state_count_7d + 1,
        flow_state_minutes_7d: stats.flow_state_minutes_7d + minutes,
        completed_flow_states_7d: stats.completed_flow_states_7d + (completed ? 1 : 0),
        completed_rounds_7d: stats.completed_rounds_7d + Number(item.completed_rounds ?? 0),
      };
    },
    emptyStats,
  );

  return {
    ...totals,
    average_flow_state_minutes:
      totals.flow_state_count_7d > 0 ? Math.round(totals.flow_state_minutes_7d / totals.flow_state_count_7d) : 0,
  };
}
