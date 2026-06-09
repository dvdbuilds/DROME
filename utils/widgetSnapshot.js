import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';

import { formatDisplayDate, formatDisplayTime } from './dateTime';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from './localStore';

export const WIDGET_SNAPSHOT_KEY = 'drome_widget_snapshot_v1';

let nativeModuleWarningShown = false;
const RECENT_WIDGET_ACTION_TTL_MS = 10000;
const recentWidgetActions = new Map();

function taskIdForWidget(task) {
  return task?.id ?? task?.local_id ?? task?.remote_id ?? task?.task_id ?? task?.rhythm_id ?? null;
}

function taskTitleForWidget(task) {
  const title = String(task?.title ?? '').trim();
  return title || null;
}

function dueTextForWidget(task) {
  if (!task) return null;
  const date = formatDisplayDate(task.due_date);
  const time = formatDisplayTime(task.due_time);
  if (date && time) return `${date} at ${time}`;
  if (date) return date;
  if (time) return time;
  if (task.preferred_time && task.preferred_time !== 'anytime') {
    return String(task.preferred_time).charAt(0).toUpperCase() + String(task.preferred_time).slice(1);
  }
  if (task.source === 'rhythm' || task.type === 'rhythm' || task.type === 'rhythm_instance') {
    return 'Due rhythm';
  }
  return null;
}

function clampPercent(value) {
  const number = Number(value ?? 0);
  if (Number.isNaN(number)) return 0;
  return Math.min(100, Math.max(0, Math.round(number)));
}

export function normalizeWidgetSnapshot(snapshot = {}) {
  const doneToday = Math.max(0, Number(snapshot.doneToday ?? 0));
  const targetToday = Math.max(0, Number(snapshot.targetToday ?? 0));
  const progressPercent =
    snapshot.progressPercent != null
      ? clampPercent(snapshot.progressPercent)
      : targetToday > 0
        ? clampPercent((doneToday / targetToday) * 100)
        : 0;

  return {
    taskId: snapshot.taskId ? String(snapshot.taskId) : null,
    taskTitle: snapshot.taskTitle ? String(snapshot.taskTitle).trim() : null,
    dueText: snapshot.dueText ? String(snapshot.dueText).trim() : null,
    doneToday,
    targetToday,
    progressPercent,
    updatedAt: snapshot.updatedAt ?? new Date().toISOString(),
  };
}

export function buildWidgetSnapshotFromTask(task, progress = {}) {
  return normalizeWidgetSnapshot({
    taskId: taskIdForWidget(task),
    taskTitle: taskTitleForWidget(task),
    dueText: dueTextForWidget(task),
    doneToday: progress.doneToday,
    targetToday: progress.targetToday,
    progressPercent: progress.progressPercent,
    updatedAt: progress.updatedAt,
  });
}

export async function saveWidgetSnapshot(snapshot) {
  const nextSnapshot = normalizeWidgetSnapshot(snapshot);
  await AsyncStorage.setItem(WIDGET_SNAPSHOT_KEY, JSON.stringify(nextSnapshot));
  await updateAndroidWidgetSnapshot(nextSnapshot);
  return nextSnapshot;
}

export async function updateAndroidWidgetSnapshot(snapshot) {
  if (Platform.OS !== 'android') {
    return { ok: false, reason: 'unsupported_platform' };
  }

  const module = NativeModules.DromeWidgetSnapshot;
  if (!module?.updateSnapshot) {
    if (__DEV__ && !nativeModuleWarningShown) {
      nativeModuleWarningShown = true;
      console.warn('[widget-snapshot] native module unavailable; rebuild Android dev client.');
    }
    return { ok: false, reason: 'native_module_unavailable' };
  }

  try {
    await module.updateSnapshot(normalizeWidgetSnapshot(snapshot));
    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[widget-snapshot] native update skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'native_update_failed' };
  }
}

export function claimWidgetAction(action, taskId) {
  const key = `${action ?? 'unknown'}:${taskId ?? 'none'}`;
  const now = Date.now();
  const lastClaimedAt = recentWidgetActions.get(key) ?? 0;
  if (now - lastClaimedAt < RECENT_WIDGET_ACTION_TTL_MS) {
    return false;
  }

  recentWidgetActions.set(key, now);
  return true;
}

export async function getWidgetSnapshot() {
  try {
    const raw = await AsyncStorage.getItem(WIDGET_SNAPSHOT_KEY);
    return raw ? normalizeWidgetSnapshot(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function isToday(value) {
  if (!value) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const today = new Date();
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  );
}

export async function getTodayWidgetProgress(userId, activeCount = 0) {
  if (!userId) {
    return {
      doneToday: 0,
      targetToday: Math.max(1, Number(activeCount ?? 0)),
      progressPercent: 0,
    };
  }

  try {
    const taskItems = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId, { includeDeleted: false });
    const doneToday = taskItems
      .map(materializeLocalItem)
      .filter((task) => task?.status === 'completed' && isToday(task.completed_at ?? task.updated_at))
      .length;
    const targetToday = Math.max(doneToday + Number(activeCount ?? 0), doneToday, 1);
    return {
      doneToday,
      targetToday,
      progressPercent: targetToday > 0 ? clampPercent((doneToday / targetToday) * 100) : 0,
    };
  } catch {
    return {
      doneToday: 0,
      targetToday: Math.max(1, Number(activeCount ?? 0)),
      progressPercent: 0,
    };
  }
}

function safeDecode(value) {
  if (value == null) return null;
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' '));
  } catch {
    return String(value);
  }
}

export function parseWidgetDeepLink(url) {
  const fallback = {
    isWidgetAction: false,
    isFlowState: false,
    action: null,
    taskId: null,
    route: null,
    path: null,
  };

  if (!url) return fallback;

  const raw = String(url);
  const match = raw.match(/^[^:]+:\/\/\/?([^/?#]*)([^?#]*)?(?:\?([^#]*))?/);
  const host = match?.[1] ?? '';
  const path = match?.[2] ?? '';
  const route = `${host}${path}`.replace(/^\/+/, '').split('/')[0] || null;
  const params = new URLSearchParams(match?.[3] ?? '');

  return {
    isWidgetAction: route === 'widget-action',
    isFlowState: route === 'flow-state',
    action: safeDecode(params.get('action')),
    taskId: safeDecode(params.get('taskId')),
    route,
    path,
  };
}
