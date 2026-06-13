import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppRegistry, Platform } from 'react-native';

import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from './localStore';
import { supabase } from './supabase';
import { completeTask } from './taskManager';
import { refreshWidgetSnapshotForUser } from './widgetSnapshot';

export const DROME_WIDGET_DONE_TASK = 'DromeWidgetDoneTask';
export const WIDGET_HEADLESS_LAST_RESULT_KEY = 'drome_widget_headless_last_result_v1';

const WIDGET_DONE_GUARD_KEY = 'drome_widget_done_guard_v1';
const WIDGET_DONE_GUARD_TTL_MS = 10000;

function getPayloadValue(data, key) {
  const value = data?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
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

async function getCurrentUserId() {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.user?.id ?? null;
  } catch (error) {
    if (__DEV__) {
      console.warn('[widget-headless] user lookup skipped:', error?.message ?? error);
    }
    return null;
  }
}

function matchesTaskId(item, taskId) {
  if (!item || !taskId) return false;
  const materialized = materializeLocalItem(item);
  const rhythmWidgetId = parseRhythmWidgetId(taskId);
  if (
    rhythmWidgetId.rhythmId &&
    [item.local_id, item.remote_id, item.data?.id, materialized?.id, materialized?.local_id, materialized?.remote_id]
      .filter(Boolean)
      .map(String)
      .includes(String(rhythmWidgetId.rhythmId))
  ) {
    return true;
  }

  return [
    item.local_id,
    item.remote_id,
    item.data?.id,
    item.data?.local_id,
    item.data?.remote_id,
    item.data?.task_id,
    item.data?.rhythm_id,
    materialized?.id,
    materialized?.local_id,
    materialized?.remote_id,
    materialized?.task_id,
    materialized?.rhythm_id,
  ]
    .filter(Boolean)
    .map(String)
    .includes(String(taskId));
}

async function findLocalWidgetItem(taskId, userId = null) {
  const collections = [LOCAL_COLLECTIONS.tasks, LOCAL_COLLECTIONS.rhythms];
  const matches = [];

  for (const collection of collections) {
    const items = await getLocalItems(collection, userId, { includeDeleted: true });
    for (const item of items) {
      if (matchesTaskId(item, taskId)) {
        matches.push({ collection, item, materialized: materializeLocalItem(item) });
      }
    }
  }

  return matches;
}

async function resolveWidgetUserId(taskId) {
  const sessionUserId = await getCurrentUserId();
  if (sessionUserId) {
    return { userId: sessionUserId, source: 'supabase_session' };
  }

  const matches = await findLocalWidgetItem(taskId, null);
  const userIds = [...new Set(matches.map((match) => match.item?.user_id).filter(Boolean).map(String))];
  if (userIds.length === 1) {
    return { userId: userIds[0], source: 'local_item_match' };
  }

  return {
    userId: null,
    source: userIds.length > 1 ? 'ambiguous_local_item_match' : 'missing',
  };
}

async function resolveCompletionTaskId(taskId, userId) {
  const matches = await findLocalWidgetItem(taskId, userId);
  const taskMatch = matches.find((match) => match.collection === LOCAL_COLLECTIONS.tasks);
  if (taskMatch) {
    return {
      completionTaskId: taskMatch.item.local_id ?? taskId,
      matched: true,
      matchType:
        taskMatch.item.local_id === taskId
          ? 'local_id'
          : taskMatch.item.remote_id === taskId
            ? 'remote_id'
            : taskMatch.item.data?.id === taskId
              ? 'data_id'
              : taskMatch.item.data?.remote_id === taskId
                ? 'data_remote_id'
                : 'derived',
      itemType: 'task',
    };
  }

  const rhythmMatch = matches.find((match) => match.collection === LOCAL_COLLECTIONS.rhythms);
  if (rhythmMatch) {
    const parsedRhythm = parseRhythmWidgetId(taskId);
    return {
      completionTaskId: taskId,
      matched: true,
      matchType: 'rhythm',
      itemType: 'rhythm',
      rhythmId: parsedRhythm.rhythmId ?? rhythmMatch.materialized?.id ?? rhythmMatch.item?.local_id ?? null,
      dueKey: parsedRhythm.dueKey ?? null,
    };
  }

  const parsedRhythm = parseRhythmWidgetId(taskId);
  if (parsedRhythm.rhythmId) {
    return {
      completionTaskId: taskId,
      matched: false,
      matchType: 'rhythm_widget_id',
      itemType: 'rhythm',
      rhythmId: parsedRhythm.rhythmId,
      dueKey: parsedRhythm.dueKey,
    };
  }

  return {
    completionTaskId: taskId,
    matched: false,
    matchType: 'unmatched',
    itemType: null,
    rhythmId: null,
    dueKey: null,
  };
}

async function writeHeadlessResult(result) {
  const nextResult = {
    ...result,
    taskId: result.taskId ? String(result.taskId) : null,
    userIdPresentOnly: Boolean(result.userIdPresentOnly),
  };
  delete nextResult.userId;

  try {
    await AsyncStorage.setItem(WIDGET_HEADLESS_LAST_RESULT_KEY, JSON.stringify(nextResult));
  } catch (error) {
    if (__DEV__) {
      console.warn('[widget-headless] result write skipped:', error?.message ?? error);
    }
  }
}

export async function getLastWidgetHeadlessResult() {
  try {
    const raw = await AsyncStorage.getItem(WIDGET_HEADLESS_LAST_RESULT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function claimHeadlessWidgetDone(taskId) {
  const key = `complete:${taskId}`;
  const now = Date.now();

  try {
    const raw = await AsyncStorage.getItem(WIDGET_DONE_GUARD_KEY);
    const state = raw ? JSON.parse(raw) : {};
    const lastAt = Number(state[key] ?? 0);
    const recentState = Object.fromEntries(
      Object.entries(state).filter(([, timestamp]) => now - Number(timestamp ?? 0) < WIDGET_DONE_GUARD_TTL_MS),
    );

    if (now - lastAt < WIDGET_DONE_GUARD_TTL_MS) {
      await AsyncStorage.setItem(WIDGET_DONE_GUARD_KEY, JSON.stringify(recentState));
      return false;
    }

    await AsyncStorage.setItem(
      WIDGET_DONE_GUARD_KEY,
      JSON.stringify({
        ...recentState,
        [key]: now,
      }),
    );
    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn('[widget-headless] duplicate guard skipped:', error?.message ?? error);
    }
    return true;
  }
}

export async function handleWidgetDoneHeadlessTask(data = {}) {
  const taskId = getPayloadValue(data, 'taskId');
  const result = {
    startedAt: new Date().toISOString(),
    hasTaskId: Boolean(taskId),
    taskId,
    hasUserId: false,
    userIdPresentOnly: false,
    userSource: null,
    taskResolution: null,
    completeAttempted: false,
    completeOk: false,
    completeError: null,
    alreadyCompleted: false,
    duplicateIgnored: false,
    refreshAttempted: false,
    refreshOk: false,
    refreshError: null,
    finishedAt: null,
  };

  await writeHeadlessResult(result);

  if (__DEV__) {
    console.log('[widget-headless] task started', {
      hasTaskId: Boolean(taskId),
      source: data?.source ?? 'widget',
    });
  }

  if (Platform.OS !== 'android' || !taskId) {
    result.completeError = Platform.OS !== 'android' ? 'unsupported_platform' : 'missing_task_id';
    result.finishedAt = new Date().toISOString();
    await writeHeadlessResult(result);
    return;
  }

  const userResolution = await resolveWidgetUserId(taskId);
  const userId = userResolution.userId;
  result.hasUserId = Boolean(userId);
  result.userIdPresentOnly = Boolean(userId);
  result.userSource = userResolution.source;
  await writeHeadlessResult(result);

  if (__DEV__) {
    console.log('[widget-headless] user resolved', {
      hasTaskId: true,
      hasUserId: Boolean(userId),
      userSource: userResolution.source,
    });
  }

  if (!userId) {
    result.completeError = 'missing_user';
    result.finishedAt = new Date().toISOString();
    await writeHeadlessResult(result);
    if (__DEV__) {
      console.warn('[widget-headless] completion skipped: no user');
    }
    return;
  }

  const claimed = await claimHeadlessWidgetDone(taskId);
  if (!claimed) {
    result.duplicateIgnored = true;
    result.finishedAt = new Date().toISOString();
    await writeHeadlessResult(result);
    if (__DEV__) {
      console.log('[widget-headless] duplicate ignored', {
        hasTaskId: true,
        hasUserId: true,
      });
    }
    return;
  }

  try {
    const taskResolution = await resolveCompletionTaskId(taskId, userId);
    result.taskResolution = {
      matched: taskResolution.matched,
      matchType: taskResolution.matchType,
      itemType: taskResolution.itemType,
      hasRhythmId: Boolean(taskResolution.rhythmId),
      hasDueKey: Boolean(taskResolution.dueKey),
    };
    result.completeAttempted = true;
    await writeHeadlessResult(result);

    const completion = await completeTask(taskResolution.completionTaskId, userId);
    result.completeOk = Boolean(completion?.ok);
    result.alreadyCompleted = Boolean(completion?.alreadyCompleted);
    result.refreshAttempted = true;
    await writeHeadlessResult(result);

    const refresh = await refreshWidgetSnapshotForUser(userId, {
      source: 'widget_headless_done',
      mode: 'replace-from-shared-selector',
      completedTaskId: taskId,
      completedResolvedTaskId: taskResolution.completionTaskId,
      completedTaskIds: [taskResolution.rhythmId, taskResolution.dueKey].filter(Boolean),
      completedItem: completion?.task ?? completion?.rhythm ?? null,
    });
    result.refreshOk = Boolean(refresh?.ok);
    result.finishedAt = new Date().toISOString();
    await writeHeadlessResult(result);

    if (__DEV__) {
      console.log('[widget-headless] completion success', {
        alreadyCompleted: Boolean(completion?.alreadyCompleted),
        refreshOk: Boolean(refresh?.ok),
        finalSnapshotHasTask: Boolean(refresh?.snapshot?.taskId),
        source: 'widget_headless_done',
      });
    }
  } catch (error) {
    result.completeError = error?.message ?? String(error ?? 'Completion failed');
    if (__DEV__) {
      console.warn('[widget-headless] completion failed:', error?.message ?? error);
    }

    result.refreshAttempted = true;
    await refreshWidgetSnapshotForUser(userId, { source: 'widget_headless_failed' })
      .then((refresh) => {
        result.refreshOk = Boolean(refresh?.ok);
      })
      .catch((refreshError) => {
        result.refreshError = refreshError?.message ?? String(refreshError ?? 'Refresh failed');
        if (__DEV__) {
          console.warn('[widget-headless] failure refresh skipped:', refreshError?.message ?? refreshError);
        }
      });
    result.finishedAt = new Date().toISOString();
    await writeHeadlessResult(result);
  }
}

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(DROME_WIDGET_DONE_TASK, () => handleWidgetDoneHeadlessTask);
  if (__DEV__) {
    console.log('[widget-headless] task registered', { taskName: DROME_WIDGET_DONE_TASK });
  }
}
