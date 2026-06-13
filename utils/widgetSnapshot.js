import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';

import { getCurrentExecutionAction } from './currentActionSelector';
import { formatDisplayDate, formatDisplayTime } from './dateTime';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from './localStore';
import { getDueRhythmExecutionItems } from './rhythmDue';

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

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object ?? {}, key);
}

function isInactiveTask(task = {}) {
  const status = String(task.status ?? '').trim().toLowerCase();
  return (
    Boolean(task.deleted_at || task.archived_at) ||
    ['completed', 'complete', 'done', 'archived', 'deleted', 'paused'].includes(status)
  );
}

function taskMatchesSnapshot(task = {}, snapshot = {}) {
  if (!snapshot?.taskId) return false;
  const target = String(snapshot.taskId);
  return [task.id, task.local_id, task.remote_id, task.task_id, task.rhythm_id]
    .filter(Boolean)
    .map(String)
    .includes(target);
}

function parseRhythmWidgetId(value) {
  const parts = String(value ?? '').split(':');
  if (parts[0] !== 'rhythm' && parts[0] !== 'rhythm_instance') {
    return { rhythmId: null, dueKey: null };
  }

  return {
    rhythmId: parts[1] ?? null,
    dueKey: parts.length > 2 ? parts.slice(2).join(':') : null,
  };
}

function itemIdentityValues(item = {}) {
  return [
    item.id,
    item.local_id,
    item.remote_id,
    item.task_id,
    item.rhythm_id,
    item.local_rhythm_id,
    item.due_key,
    item.completed_due_key,
    item.data?.id,
    item.data?.local_id,
    item.data?.remote_id,
    item.data?.task_id,
    item.data?.rhythm_id,
  ]
    .filter(Boolean)
    .map(String);
}

function buildCompletedIdentity(options = {}) {
  const values = [
    options.completedTaskId,
    options.completedResolvedTaskId,
    ...(Array.isArray(options.completedTaskIds) ? options.completedTaskIds : []),
    ...itemIdentityValues(options.completedItem),
  ]
    .filter(Boolean)
    .map(String);

  const ids = new Set(values);
  const rhythmMatches = [];
  for (const value of values) {
    const parsed = parseRhythmWidgetId(value);
    if (parsed.rhythmId) {
      ids.add(parsed.rhythmId);
      if (parsed.dueKey) ids.add(parsed.dueKey);
      rhythmMatches.push(parsed);
    }
  }

  const completedItemRhythmId = options.completedItem?.rhythm_id ?? options.completedItem?.local_rhythm_id;
  const completedItemDueKey = options.completedItem?.due_key ?? options.completedItem?.completed_due_key;
  if (completedItemRhythmId) {
    ids.add(String(completedItemRhythmId));
    rhythmMatches.push({
      rhythmId: String(completedItemRhythmId),
      dueKey: completedItemDueKey ? String(completedItemDueKey) : null,
    });
  }
  if (completedItemDueKey) ids.add(String(completedItemDueKey));

  return { ids, rhythmMatches };
}

function snapshotMatchesCompleted(snapshot = {}, completedIdentity = {}) {
  const snapshotTaskId = snapshot?.taskId ? String(snapshot.taskId) : null;
  if (!snapshotTaskId || completedIdentity.ids?.size === 0) {
    return false;
  }

  if (completedIdentity.ids.has(snapshotTaskId)) {
    return true;
  }

  const snapshotRhythm = parseRhythmWidgetId(snapshotTaskId);
  if (!snapshotRhythm.rhythmId) {
    return false;
  }

  return (completedIdentity.rhythmMatches ?? []).some((completed) => {
    if (!completed?.rhythmId || String(completed.rhythmId) !== String(snapshotRhythm.rhythmId)) {
      return false;
    }
    if (completed.dueKey && snapshotRhythm.dueKey) {
      return String(completed.dueKey) === String(snapshotRhythm.dueKey);
    }
    return Boolean(completed.dueKey || snapshotRhythm.dueKey);
  });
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

export function buildWidgetProgress(doneToday = 0, remainingToday = 0) {
  const safeDoneToday = Math.max(0, Number(doneToday ?? 0) || 0);
  const safeRemainingToday = Math.max(0, Number(remainingToday ?? 0) || 0);
  const targetToday = Math.max(safeDoneToday + safeRemainingToday, 1);
  const progressPercent = safeDoneToday > 0 ? clampPercent((safeDoneToday / targetToday) * 100) : 0;

  if (__DEV__) {
    console.log('[widget-progress]', {
      doneToday: safeDoneToday,
      remainingToday: safeRemainingToday,
      targetToday,
      progressPercent,
    });
  }

  return {
    doneToday: safeDoneToday,
    remainingToday: safeRemainingToday,
    targetToday,
    progressPercent,
  };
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
    return buildWidgetProgress(doneToday, activeCount);
  } catch {
    return buildWidgetProgress(0, activeCount);
  }
}

async function getLocalTaskProgressInputs(userId) {
  const taskItems = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId, { includeDeleted: false });
  const rhythmItems = await getLocalItems(LOCAL_COLLECTIONS.rhythms, userId, { includeDeleted: false });
  const tasks = taskItems.map(materializeLocalItem).filter(Boolean);
  const rhythms = rhythmItems.map(materializeLocalItem).filter(Boolean);
  const doneToday = tasks
    .filter((task) => task?.status === 'completed' && isToday(task.completed_at ?? task.updated_at))
    .length;
  const doneRhythmsToday = rhythms
    .filter((rhythm) => isToday(rhythm.last_completed_at))
    .length;
  const activeTasks = tasks.filter((task) => !isInactiveTask(task));
  const dueRhythmItems = getDueRhythmExecutionItems(rhythms, new Date());

  return {
    tasks,
    activeTasks,
    rhythms,
    dueRhythmItems,
    doneTasksToday: doneToday,
    doneRhythmsToday,
    doneToday: doneToday + doneRhythmsToday,
    remainingToday: activeTasks.length + dueRhythmItems.length,
  };
}

export async function refreshWidgetSnapshotForUser(userId, options = {}) {
  if (!userId) {
    return { ok: false, reason: 'missing_user' };
  }

  try {
    const hasCurrentTaskOption = hasOwn(options, 'currentTask');
    const previousSnapshot = await getWidgetSnapshot();
    const sharedSelectorRequested = options.mode === 'replace-from-shared-selector';
    const {
      tasks,
      activeTasks,
      doneToday,
      doneTasksToday,
      doneRhythmsToday,
      remainingToday: localRemainingToday,
    } =
      await getLocalTaskProgressInputs(userId);
    const remainingToday =
      options.remainingToday != null
        ? Number(options.remainingToday)
        : localRemainingToday;
    const progress = buildWidgetProgress(doneToday, remainingToday);
    const previousTaskMatch = previousSnapshot?.taskId
      ? activeTasks.find((task) => taskMatchesSnapshot(task, previousSnapshot)) ??
        tasks.find((task) => taskMatchesSnapshot(task, previousSnapshot))
      : null;
    const previousTaskStillActive = previousSnapshot?.taskId
      ? previousTaskMatch
        ? !isInactiveTask(previousTaskMatch)
        : true
      : false;
    const completedIdentity = buildCompletedIdentity(options);
    const clearCompletedRequested =
      options.mode === 'clear-completed' ||
      sharedSelectorRequested ||
      options.clearCompleted === true ||
      Boolean(options.completedTaskId);
    const clearCompletedMatch =
      clearCompletedRequested && snapshotMatchesCompleted(previousSnapshot, completedIdentity);
    const sharedSelection = sharedSelectorRequested
      ? await getCurrentExecutionAction(userId, {
          source: options.source ?? 'widget_refresh',
          completedTaskId: options.completedTaskId,
          completedResolvedTaskId: options.completedResolvedTaskId,
          completedTaskIds: options.completedTaskIds,
          completedItem: options.completedItem,
        })
      : null;
    const selectorTask = sharedSelection?.currentTask ?? null;
    const selectorQueue = sharedSelection?.queue ?? null;
    const selectorRemainingToday = Array.isArray(selectorQueue) ? selectorQueue.length : null;
    const effectiveRemainingToday = selectorRemainingToday ?? remainingToday;
    const effectiveProgress = selectorRemainingToday == null
      ? progress
      : buildWidgetProgress(doneToday, effectiveRemainingToday);
    const shouldReplaceTask = hasCurrentTaskOption || (sharedSelectorRequested && Boolean(selectorTask));
    const shouldPreservePreviousTask = !shouldReplaceTask && previousTaskStillActive && !clearCompletedMatch;
    const currentTask = hasCurrentTaskOption ? options.currentTask ?? null : selectorTask;
    const snapshot = shouldReplaceTask
      ? buildWidgetSnapshotFromTask(currentTask, effectiveProgress)
      : shouldPreservePreviousTask
        ? normalizeWidgetSnapshot({
            ...previousSnapshot,
            doneToday: effectiveProgress.doneToday,
            targetToday: effectiveProgress.targetToday,
            progressPercent: effectiveProgress.progressPercent,
            updatedAt: new Date().toISOString(),
          })
        : normalizeWidgetSnapshot({
            taskId: null,
            taskTitle: null,
            dueText: clearCompletedMatch ? 'Finding your next action...' : null,
            doneToday: effectiveProgress.doneToday,
            targetToday: effectiveProgress.targetToday,
            progressPercent: effectiveProgress.progressPercent,
            updatedAt: new Date().toISOString(),
          });
    const saved = await saveWidgetSnapshot(snapshot);

    if (__DEV__) {
      console.log('[widget-snapshot] refreshed', {
        source: options.source ?? 'unknown',
        mode: sharedSelectorRequested
          ? 'replace-from-shared-selector'
          : shouldReplaceTask
            ? 'replace-task'
            : 'progress-only',
        hasCurrentTaskOption,
        preservedPreviousTask: shouldPreservePreviousTask,
        replacedTask: shouldReplaceTask,
        sharedSelectorRequested,
        sharedSelectorCandidateCount: selectorQueue?.length ?? null,
        sharedSelectorSelectedId: selectorTask?.id ?? null,
        completedTaskId: options.completedTaskId ?? null,
        previousSnapshotTaskId: previousSnapshot?.taskId ?? null,
        clearCompletedMatch,
        clearedTask: clearCompletedMatch || (!shouldReplaceTask && !shouldPreservePreviousTask),
        taskIdWritten: saved.taskId,
        hasTask: Boolean(saved.taskId && saved.taskTitle),
        remainingToday: effectiveProgress.remainingToday,
        doneTasksToday,
        doneRhythmsToday,
        doneToday: effectiveProgress.doneToday,
        targetToday: effectiveProgress.targetToday,
        progressPercent: effectiveProgress.progressPercent,
      });
    }

    return { ok: true, snapshot: saved };
  } catch (error) {
    if (__DEV__) {
      console.warn('[widget-snapshot] refresh skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'refresh_failed' };
  }
}

// Android widgets redraw from SharedPreferences. Home and silent widget Done both use
// currentActionSelector for replacement so the widget does not drift to a different action.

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
