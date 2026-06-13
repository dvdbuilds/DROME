import { getBehavioralProfile } from './behavioralProfile';
import {
  getMomentumState,
  selectNextExecutableTask,
} from './executionEngine';
import {
  getExecutionQueue,
  getSessionState,
  selectNextTask,
} from './taskManager';

function normalizeId(value) {
  return value == null ? null : String(value);
}

function parseRhythmExecutionId(value) {
  const parts = String(value ?? '').split(':');
  if (parts[0] !== 'rhythm' && parts[0] !== 'rhythm_instance') {
    return { rhythmId: null, dueKey: null };
  }

  return {
    rhythmId: parts[1] ?? null,
    dueKey: parts.length > 2 ? parts.slice(2).join(':') : null,
  };
}

export function executionItemIdentityValues(item = {}) {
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

export function sameExecutionItemIdentity(a, b) {
  if (!a || !b) return false;
  const ids = new Set(executionItemIdentityValues(a));
  return executionItemIdentityValues(b).some((id) => ids.has(id));
}

export function findExecutionItemById(queue = [], id) {
  const target = normalizeId(id);
  if (!target) return null;

  return queue.find((item) => executionItemIdentityValues(item).includes(target)) ?? null;
}

function buildCompletedIdentity(options = {}) {
  const values = [
    options.completedTaskId,
    options.completedResolvedTaskId,
    ...(Array.isArray(options.completedTaskIds) ? options.completedTaskIds : []),
    ...executionItemIdentityValues(options.completedItem),
  ]
    .filter(Boolean)
    .map(String);

  const ids = new Set(values);
  const rhythmMatches = [];
  for (const value of values) {
    const parsed = parseRhythmExecutionId(value);
    if (parsed.rhythmId) {
      ids.add(String(parsed.rhythmId));
      if (parsed.dueKey) ids.add(String(parsed.dueKey));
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

function itemMatchesCompletedIdentity(item = {}, completedIdentity = {}) {
  if (!item || completedIdentity.ids?.size === 0) return false;

  if (executionItemIdentityValues(item).some((id) => completedIdentity.ids.has(id))) {
    return true;
  }

  const itemRhythmId = item.rhythm_id ?? item.local_rhythm_id ?? parseRhythmExecutionId(item.id).rhythmId;
  const itemDueKey = item.due_key ?? item.completed_due_key ?? parseRhythmExecutionId(item.id).dueKey;
  if (!itemRhythmId) return false;

  return (completedIdentity.rhythmMatches ?? []).some((completed) => {
    if (!completed?.rhythmId || String(completed.rhythmId) !== String(itemRhythmId)) {
      return false;
    }

    if (completed.dueKey && itemDueKey) {
      return String(completed.dueKey) === String(itemDueKey);
    }

    return Boolean(completed.dueKey || itemDueKey);
  });
}

export function selectCurrentExecutionAction({
  queue = [],
  executionContext = {},
  profile = null,
  sessionState = null,
  smartSelection = null,
  focusTaskId = null,
  skippedTaskId = null,
  completedIdentity = null,
  source = 'unknown',
} = {}) {
  const sourceQueue = Array.isArray(queue) ? queue.filter(Boolean) : [];
  const filteredQueue = completedIdentity
    ? sourceQueue.filter((item) => !itemMatchesCompletedIdentity(item, completedIdentity))
    : sourceQueue;
  const preferredTask =
    selectNextExecutableTask(filteredQueue, executionContext) ??
    selectNextTask(filteredQueue, profile, sessionState);
  const alternateQueue = skippedTaskId
    ? filteredQueue.filter((item) => !sameExecutionItemIdentity(item, { id: skippedTaskId }))
    : filteredQueue;
  const alternateTask =
    selectNextExecutableTask(alternateQueue, executionContext) ??
    selectNextTask(alternateQueue, profile, sessionState);
  const smartSelectedTask = smartSelection?.taskId
    ? findExecutionItemById(filteredQueue, smartSelection.taskId)
    : null;
  const focusedTask = typeof focusTaskId === 'string'
    ? findExecutionItemById(filteredQueue, focusTaskId)
    : null;
  const currentTask = focusedTask ?? smartSelectedTask ?? alternateTask ?? preferredTask ?? null;

  if (__DEV__) {
    console.log('[current-action-selector] selected', {
      source,
      candidateCount: filteredQueue.length,
      originalCandidateCount: sourceQueue.length,
      selectedId: currentTask?.id ?? null,
      selectedType: currentTask?.type ?? currentTask?.source ?? null,
      excludedCompletedId: Boolean(completedIdentity && filteredQueue.length !== sourceQueue.length),
      fallbackUsed: !currentTask,
    });
  }

  return {
    currentTask,
    preferredTask,
    alternateTask,
    smartSelectedTask,
    focusedTask,
    queue: filteredQueue,
  };
}

async function safeGetSessionState(userId) {
  try {
    return await getSessionState(userId);
  } catch (error) {
    if (__DEV__) {
      console.warn('[current-action-selector] session lookup skipped:', error?.message ?? error);
    }
    return {
      momentum: 50,
      consecutiveSkips: 0,
      difficultyLevel: 3,
      tasksToday: 0,
      profile: null,
    };
  }
}

async function safeGetMomentumState() {
  try {
    return await getMomentumState();
  } catch (error) {
    if (__DEV__) {
      console.warn('[current-action-selector] momentum lookup skipped:', error?.message ?? error);
    }
    return {
      momentum: 20,
      consecutiveSkips: 0,
      currentFloorLevel: 1,
    };
  }
}

async function safeGetBehavioralProfile(userId) {
  try {
    return await getBehavioralProfile(userId);
  } catch (error) {
    if (__DEV__) {
      console.warn('[current-action-selector] profile lookup skipped:', error?.message ?? error);
    }
    return null;
  }
}

export async function getCurrentExecutionAction(userId, options = {}) {
  if (!userId) {
    return { currentTask: null, queue: [], reason: 'missing_user' };
  }

  const source = options.source ?? 'unknown';
  const sessionBase = options.sessionState ?? await safeGetSessionState(userId);
  const momentumState = options.executionMomentumState ?? await safeGetMomentumState();
  const sessionState = {
    ...sessionBase,
    momentum: momentumState?.momentum ?? sessionBase?.momentum ?? 50,
    consecutiveSkips: momentumState?.consecutiveSkips ?? sessionBase?.consecutiveSkips ?? 0,
    difficultyLevel: momentumState?.currentFloorLevel ?? sessionBase?.difficultyLevel ?? 3,
  };
  const profile =
    options.profile ??
    options.behavioralProfile ??
    sessionState?.profile ??
    await safeGetBehavioralProfile(userId);
  const executionContext = options.executionContext ?? {
    now: new Date(),
    momentumState: {
      momentum: sessionState.momentum,
      currentFloorLevel: sessionState.difficultyLevel,
      consecutiveSkips: sessionState.consecutiveSkips,
    },
    preferredWorkTime: profile?.preferred_work_time ?? null,
    behavioralProfile: options.behavioralProfile ?? profile,
  };
  const queue = Array.isArray(options.queue)
    ? options.queue
    : await getExecutionQueue(userId, {
        localOnly: options.localOnly ?? true,
        session: sessionState,
      });
  const completedIdentity = options.completedIdentity ?? buildCompletedIdentity(options);
  const selection = selectCurrentExecutionAction({
    queue,
    executionContext,
    profile,
    sessionState,
    smartSelection: options.smartSelection ?? null,
    focusTaskId: options.focusTaskId ?? null,
    skippedTaskId: options.skippedTaskId ?? null,
    completedIdentity,
    source,
  });

  return {
    ...selection,
    profile,
    sessionState,
    executionContext,
  };
}
