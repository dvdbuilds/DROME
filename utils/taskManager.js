import { supabase } from './supabase';
import * as Crypto from 'expo-crypto';
import { trackEvent } from './eventTracker';
import { analyzeTaskActionability } from './actionability';
import {
  LOCAL_COLLECTIONS,
  enqueueSyncOperation,
  findLocalItem,
  getLocalItems,
  materializeLocalItem,
  saveLocalItem,
  softDeleteLocalItem,
  updateLocalItem,
} from './localStore';
import { dedupeByStableId } from './dedupe';
import { cancelNotificationsByPrefix } from './notifications';
import { cancelSmartReminderForItem } from './smartReminders';
import { processSyncQueue } from './sync';
import {
  completeRhythm,
  getRhythmDueKey,
  getRhythmTimingState,
  getRhythms,
  updateRhythm,
} from './rhythmManager';
import {
  getDueRhythmExecutionItems,
  isRhythmDue,
  rhythmToExecutionItem,
} from './rhythmDue';
import { getDurationFitScore, getEstimatedMinutes } from './duration';
import { formatDateInput } from './dateTime';

const IMPORTANCE_WEIGHTS = {
  kinda: 1,
  a_lot: 2,
  critical: 3,
};

const MOMENTUM_EVENTS = {
  task_completed: 6,
  task_skipped: -2,
  breakdown_requested: 1,
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;

function reminderIdsForTask(taskOrId, fallbackId = null) {
  const ids = [
    typeof taskOrId === 'string' ? taskOrId : null,
    taskOrId?.id,
    taskOrId?.remote_id,
    taskOrId?.local_id,
    taskOrId?.data?.id,
    taskOrId?.data?.local_id,
    fallbackId,
  ].filter(Boolean);
  return [...new Set(ids.map(String))];
}

function cancelTaskReminders(taskOrId, fallbackId = null) {
  const ids = reminderIdsForTask(taskOrId, fallbackId);
  if (ids.length === 0) return;
  void Promise.all(
    ids.flatMap((id) => [
      cancelNotificationsByPrefix(`task:${id}`),
      cancelSmartReminderForItem(id, { clearHistory: true }),
    ]),
  ).catch((error) => {
    if (__DEV__) {
      console.warn('[tasks] reminder cleanup skipped:', error?.message ?? error);
    }
  });
}

function taskReminderTimingChanged(updates = {}) {
  return ['due_date', 'due_time', 'preferred_time', 'status'].some((key) =>
    Object.prototype.hasOwnProperty.call(updates, key),
  );
}

function isTaskCompleteStatus(status) {
  return ['completed', 'complete', 'done'].includes(String(status ?? '').trim().toLowerCase());
}

function isTaskInactiveStatus(status) {
  return ['completed', 'complete', 'done', 'archived', 'deleted'].includes(String(status ?? '').trim().toLowerCase());
}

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

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseDifficulty(difficulty) {
  const parsed = Number.parseInt(String(difficulty ?? 3), 10);
  return clamp(Number.isNaN(parsed) ? 3 : parsed, 1, 5);
}

function asRemoteTaskId(task, fallbackId) {
  const candidate = task?.remote_id ?? task?.id ?? fallbackId;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(candidate ?? ''),
  )
    ? candidate
    : null;
}

function isRhythmInstanceId(id) {
  return String(id ?? '').startsWith('rhythm_instance:') || String(id ?? '').startsWith('rhythm:');
}

function parseRhythmInstanceId(id) {
  const [, rhythmId] = String(id ?? '').split(':');
  return rhythmId || null;
}

function parseRhythmInstanceDueKey(id) {
  const parts = String(id ?? '').split(':');
  return parts.length > 2 ? parts.slice(2).join(':') : null;
}

function difficultyFromRhythm(rhythm) {
  if (rhythm?.difficulty) {
    return rhythm.difficulty;
  }
  if (Array.isArray(rhythm?.micro_steps) && rhythm.micro_steps.length >= 5) {
    return '3';
  }
  if ((rhythm?.estimated_minutes ?? 0) >= 45) {
    return '3';
  }
  return '2';
}

function minutesSinceStartOfDay(date) {
  return date.getHours() * 60 + date.getMinutes();
}

function parseDueDateTime(task) {
  if (!task?.due_date) return null;
  const formatted = formatDateInput(task.due_date);
  const due = formatted ? new Date(`${formatted}T23:59:59`) : new Date(task.due_date);
  if (Number.isNaN(due.getTime())) return null;

  if (task.due_time && /^\d{1,2}:\d{2}/.test(String(task.due_time))) {
    const [hour, minute] = String(task.due_time).split(':').map(Number);
    if (Number.isFinite(hour) && Number.isFinite(minute)) {
      due.setHours(hour, minute, 0, 0);
    }
  }

  return due;
}

function ageHours(value, now = new Date()) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return (now.getTime() - date.getTime()) / (60 * 60 * 1000);
}

function getPreferredTimeWindow(preferredTime) {
  switch (preferredTime) {
    case 'morning':
      return [5 * 60, 12 * 60];
    case 'afternoon':
      return [12 * 60, 17 * 60];
    case 'evening':
      return [17 * 60, 21 * 60];
    case 'night':
      return [21 * 60, 29 * 60];
    default:
      return null;
  }
}

function getTaskTimingScore(task, now = new Date()) {
  if (task?.type === 'rhythm_instance' || task?.type === 'rhythm') {
    return 0;
  }

  let score = 0;
  const due = parseDueDateTime(task);
  if (due) {
    const msUntil = due.getTime() - now.getTime();
    const daysUntil = msUntil / (24 * 60 * 60 * 1000);
    const sameDay = due.toDateString() === now.toDateString();

    if (msUntil < 0) {
      score += 2.4;
    } else if (sameDay) {
      score += task.due_time ? 1.8 : 1.35;
    } else if (daysUntil <= 1.25) {
      score += 0.85;
    } else if (daysUntil <= 3) {
      score += 0.35;
    } else if (daysUntil > 7) {
      score -= 0.25;
    }

    if (task.due_time && msUntil >= 0 && msUntil <= 90 * 60 * 1000) {
      score += 0.75;
    }
  }

  const window = getPreferredTimeWindow(task?.preferred_time);
  if (window) {
    let currentMinutes = minutesSinceStartOfDay(now);
    const [start, end] = window;
    if (end > 24 * 60 && currentMinutes < 5 * 60) {
      currentMinutes += 24 * 60;
    }

    if (currentMinutes >= start && currentMinutes < end) {
      score += 0.35;
    } else {
      score -= 0.08;
    }
  }

  return score;
}

function isExecutableQueueItem(task = {}) {
  if (task.type === 'rhythm_instance' || task.type === 'rhythm') {
    return true;
  }

  const status = String(task.status ?? '').trim().toLowerCase();
  if (task.deleted_at || task.archived_at || ['completed', 'complete', 'done', 'archived', 'deleted'].includes(status)) {
    return false;
  }
  if (task.is_actionable === false) {
    return false;
  }
  return !analyzeTaskActionability(task.title ?? '').reason;
}

export function createRhythmInstance(rhythm) {
  return rhythmToExecutionItem(rhythm);
}

async function getLocalTasks(userId) {
  const allLocalItems = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId, {
    includeDeleted: true,
  });
  const tasks = allLocalItems
    .filter((item) => !item.deleted_at)
    .map(materializeLocalItem)
    .filter((task) => task?.status === 'active' && !task.deleted_at)
    .map((task) => ({ ...task, type: 'task', source: task.source ?? 'task' }));

  return { allLocalItems, tasks };
}

async function getLocalRhythmQueueItems(userId, now = new Date(), { includeFuture = false } = {}) {
  const allLocalItems = await getLocalItems(LOCAL_COLLECTIONS.rhythms, userId, {
    includeDeleted: true,
  });
  const rhythms = allLocalItems
    .filter((item) => !item.deleted_at)
    .map(materializeLocalItem)
    .filter((rhythm) => rhythm?.status === 'active' && !rhythm.deleted_at);
  const rhythmItems = rhythms
    .filter((rhythm) => includeFuture || isRhythmDue(rhythm, now))
    .map(createRhythmInstance)
    .filter(Boolean);

  return { rhythms, rhythmItems };
}

async function getRhythmQueueItems(userId, now = new Date(), { includeFuture = false } = {}) {
  try {
    const rhythms = await getRhythms(userId);
    return includeFuture
      ? rhythms.map(createRhythmInstance).filter(Boolean)
      : getDueRhythmExecutionItems(rhythms, now);
  } catch (error) {
    if (__DEV__) {
      console.warn('[tasks] rhythm queue merge failed:', error?.message ?? error);
    }
    return [];
  }
}

function dedupeQueueItems(items) {
  return dedupeByStableId(items, { entity: 'tasks' });
}

function isActiveReviewTask(task = {}) {
  const status = String(task.status ?? '').trim().toLowerCase();
  return !(
    task.deleted_at ||
    task.archived_at ||
    ['completed', 'complete', 'done', 'archived', 'deleted'].includes(status)
  );
}

function sortQueueItems(items, session) {
  return [...items].filter(isExecutableQueueItem).sort(
    (a, b) => scoreTask(b, session?.profile, session) - scoreTask(a, session?.profile, session),
  );
}

function logExecutionQueueDebug({
  localTaskCount,
  localRhythmCount,
  rhythmInstanceCount,
  finalQueue,
  session,
}) {
  if (!__DEV__) {
    return;
  }

  const selected = finalQueue[0] ?? null;
  const selectedTiming = selected?.type === 'rhythm_instance' || selected?.type === 'rhythm'
    ? selected.timing ?? getRhythmTimingState(selected)
    : null;
  if (__DEV__) console.log('[home] execution queue summary', {
    localTaskCount,
    localRhythmCount,
    generatedRhythmInstanceCount: rhythmInstanceCount,
    finalExecutionQueueCount: finalQueue.length,
    selectedItemType: selected?.type ?? null,
    selectedScore: selected ? scoreTask(selected, session?.profile, session) : null,
    selectedReason: selectedTiming?.reason ?? null,
  });
}

function scoreTask(task, userProfile, session) {
  if (!isExecutableQueueItem(task)) {
    return Number.NEGATIVE_INFINITY;
  }

  const importance = IMPORTANCE_WEIGHTS[task.importance] ?? IMPORTANCE_WEIGHTS.kinda;
  const difficulty = parseDifficulty(task.difficulty);
  const easiness = 6 - difficulty;
  let score = importance * 0.6 + easiness * 0.4;

  if (task.type === 'rhythm_instance' || task.type === 'rhythm') {
    const timing = task.timing ?? getRhythmTimingState(task);
    if (timing.state === 'future') {
      score -= 8;
    } else if (timing.state === 'eligible') {
      score += task.preferred_time === 'anytime' ? 0.15 : 0.65;
    } else if (timing.state === 'due') {
      score += 2.25;
    } else if (timing.state === 'overdue') {
      score += 3.25;
    }

  }

  score += getDurationFitScore(task, {
    userProfile,
    session,
    momentum: session?.momentum,
    consecutiveSkips: session?.consecutiveSkips,
  }).score;
  score += getTaskTimingScore(task);

  const quickCaptureAge = task.source === 'quick_capture'
    ? ageHours(task.created_at ?? task.updated_at)
    : null;
  if (Number.isFinite(quickCaptureAge) && quickCaptureAge >= 0) {
    score += quickCaptureAge <= 2 ? 0.8 : quickCaptureAge <= 24 ? 0.25 : 0;
  }

  const hasStrongSignal =
    task.due_date ||
    task.due_time ||
    (task.preferred_time && task.preferred_time !== 'anytime') ||
    importance >= IMPORTANCE_WEIGHTS.a_lot ||
    (Number.isFinite(quickCaptureAge) && quickCaptureAge >= 0 && quickCaptureAge <= 6);
  if (difficulty === 1 && !hasStrongSignal) {
    score -= 0.8;
  }

  if ((task.skip_count ?? 0) >= 2) {
    score *= 0.7;
  }

  const targetDifficulty = Number(session?.difficultyLevel ?? userProfile?.preferred_step_count);
  if (!Number.isNaN(targetDifficulty) && targetDifficulty === difficulty) {
    score += 0.5;
  }

  return score;
}

export function selectNextTask(tasks, userProfile = null, session = null) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return null;
  }

  return [...tasks].filter(isExecutableQueueItem).sort((a, b) => {
    const scoreDelta = scoreTask(b, userProfile, session) - scoreTask(a, userProfile, session);
    if (scoreDelta !== 0) {
      return scoreDelta;
    }
    return new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime();
  })[0];
}

export function getTaskDurationSignal(task, userProfile = null, session = null) {
  const duration = getEstimatedMinutes(task, userProfile);
  const fit = getDurationFitScore(task, {
    userProfile,
    session,
    momentum: session?.momentum,
    consecutiveSkips: session?.consecutiveSkips,
  });

  return {
    ...duration,
    fitScore: fit.score,
    reason: fit.reason,
    suggestBreakdown: fit.suggestBreakdown,
  };
}

export async function getSessionState(userId) {
  if (!userId) {
    return {
      momentum: 50,
      consecutiveSkips: 0,
      difficultyLevel: 3,
      tasksToday: 0,
      profile: null,
    };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let profile = null;
  let events = [];
  let tasksToday = 0;

  try {
    const [profileResult, eventResult, taskResult] = await Promise.all([
      supabase.from('behavioral_profiles').select('*').eq('user_id', userId).maybeSingle(),
      supabase
        .from('behavioral_events')
        .select('event_type, created_at, momentum_at_event, difficulty_level')
        .eq('user_id', userId)
        .gte('created_at', today.toISOString())
        .order('created_at', { ascending: false })
        .limit(25),
      supabase
        .from('tasks')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('status', 'completed')
        .gte('completed_at', today.toISOString()),
    ]);

    profile = profileResult.data ?? null;
    events = eventResult.data ?? [];
    tasksToday = taskResult.count ?? 0;
  } catch (error) {
    if (__DEV__) {
      console.warn('[tasks] session state cloud fetch failed:', error?.message ?? error);
    }
  }

  const recentEvents = events ?? [];
  let consecutiveSkips = 0;
  for (const event of recentEvents) {
    if (event.event_type !== 'task_skipped') {
      break;
    }
    consecutiveSkips += 1;
  }

  const momentum = clamp(
    Math.round(recentEvents[0]?.momentum_at_event ?? profile?.momentum_avg ?? 50),
    0,
    100,
  );
  const difficultyLevel = clamp(
    3 + (momentum >= 70 ? 1 : 0) - (momentum <= 35 || consecutiveSkips >= 2 ? 1 : 0),
    1,
    5,
  );

  return {
    momentum,
    consecutiveSkips,
    difficultyLevel,
    tasksToday,
    profile,
  };
}

export async function getExecutionQueue(userId, options = {}) {
  if (!userId) {
    return [];
  }

  const now = new Date();
  const [session, localTaskState, localRhythmState] = await Promise.all([
    options.session || options.localOnly
      ? Promise.resolve(options.session ?? {
          momentum: 50,
          consecutiveSkips: 0,
          difficultyLevel: 3,
          tasksToday: 0,
          profile: null,
        })
      : getSessionState(userId),
    getLocalTasks(userId),
    getLocalRhythmQueueItems(userId, now, { includeFuture: options.includeFutureRhythms }),
  ]);
  const localQueue = sortQueueItems(
    dedupeQueueItems([...localTaskState.tasks, ...localRhythmState.rhythmItems]),
    session,
  );

  if (options.localOnly) {
    logExecutionQueueDebug({
      localTaskCount: localTaskState.tasks.length,
      localRhythmCount: localRhythmState.rhythms.length,
      rhythmInstanceCount: localRhythmState.rhythmItems.length,
      finalQueue: localQueue,
      session,
    });
    return localQueue;
  }

  try {
    const [taskResult, rhythmItems] = await Promise.all([
      supabase
        .from('tasks')
        .select('*')
        .eq('user_id', userId)
        .eq('status', 'active'),
      getRhythmQueueItems(userId, now, { includeFuture: options.includeFutureRhythms }),
    ]);
    const { data, error } = taskResult;

    if (error) {
      throw error;
    }

    const localByRemote = new Map(
      localTaskState.allLocalItems
        .map(materializeLocalItem)
        .filter(
          (task) => task?.remote_id && (task.sync_status !== 'synced' || task.deleted_at),
        )
        .map((task) => [task.remote_id, task]),
    );
    await Promise.all(
      (data ?? [])
        .filter((task) => !localByRemote.has(task.id))
        .map((task) =>
          saveLocalItem(LOCAL_COLLECTIONS.tasks, userId, task, {
            local_id: task.id,
            remote_id: task.id,
            sync_status: 'synced',
            prefix: 'task',
          }).catch((error) => {
            if (__DEV__) {
              console.warn('[tasks] local cache write skipped:', error?.message ?? error);
            }
          }),
        ),
    );
    const mergedTasks = dedupeByStableId([
      ...(data ?? [])
        .map((task) => {
          const mergedTask = localByRemote.get(task.id) ?? task;
          return { ...mergedTask, type: 'task', source: mergedTask.source ?? 'task' };
        })
        .filter((task) => !task.deleted_at && task.status === 'active'),
      ...localTaskState.tasks.filter((task) => !task.remote_id),
    ], { entity: 'tasks' });
    const finalQueue = sortQueueItems(dedupeQueueItems([...mergedTasks, ...rhythmItems]), session);
    logExecutionQueueDebug({
      localTaskCount: localTaskState.tasks.length,
      localRhythmCount: localRhythmState.rhythms.length,
      rhythmInstanceCount: rhythmItems.length,
      finalQueue,
      session,
    });
    return finalQueue;
  } catch (error) {
    if (__DEV__) {
      console.warn('[tasks] cloud queue fetch failed; using local tasks:', error?.message ?? error);
    }
  }

  return localQueue;
}

export async function getTaskReviewItems(userId, options = {}) {
  if (!userId) {
    return [];
  }

  const localTaskState = await getLocalTasks(userId);
  const localReviewTasks = localTaskState.tasks
    .filter(isActiveReviewTask)
    .map((task) => ({ ...task, type: 'task', source: task.source ?? 'task' }));

  if (options.localOnly) {
    if (__DEV__) {
      console.log('[tasks-review] local summary', {
        taskCount: localReviewTasks.length,
        hiddenLocalCount: localTaskState.allLocalItems.length - localReviewTasks.length,
      });
    }
    return dedupeByStableId(localReviewTasks, { entity: 'tasks' });
  }

  try {
    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'active');

    if (error) {
      throw error;
    }

    const localByRemote = new Map(
      localTaskState.allLocalItems
        .map(materializeLocalItem)
        .filter(
          (task) => task?.remote_id && (task.sync_status !== 'synced' || task.deleted_at),
        )
        .map((task) => [task.remote_id, task]),
    );

    await Promise.all(
      (data ?? [])
        .filter((task) => !localByRemote.has(task.id))
        .map((task) =>
          saveLocalItem(LOCAL_COLLECTIONS.tasks, userId, task, {
            local_id: task.id,
            remote_id: task.id,
            sync_status: 'synced',
            prefix: 'task',
          }).catch((error) => {
            if (__DEV__) {
              console.warn('[tasks-review] local cache write skipped:', error?.message ?? error);
            }
          }),
        ),
    );

    const cloudIds = new Set((data ?? []).map((task) => task.id).filter(Boolean));
    const localTasksToPreserve = localReviewTasks.filter((task) => {
      if (!task.remote_id) {
        return true;
      }
      if (task.sync_status !== 'synced') {
        return true;
      }
      return !cloudIds.has(task.remote_id);
    });

    const mergedTasks = dedupeByStableId([
      ...(data ?? [])
        .map((task) => {
          const mergedTask = localByRemote.get(task.id) ?? task;
          return { ...mergedTask, type: 'task', source: mergedTask.source ?? 'task' };
        })
        .filter(isActiveReviewTask),
      ...localTasksToPreserve,
    ], { entity: 'tasks' });

    if (__DEV__) {
      console.log('[tasks-review] load summary', {
        cloudTaskCount: data?.length ?? 0,
        localTaskCount: localReviewTasks.length,
        visibleTaskCount: mergedTasks.length,
        hiddenLocalCount: localTaskState.allLocalItems.length - localReviewTasks.length,
      });
    }

    return mergedTasks;
  } catch (error) {
    if (__DEV__) {
      console.warn('[tasks-review] cloud fetch failed; using local tasks:', error?.message ?? error);
    }
  }

  return dedupeByStableId(localReviewTasks, { entity: 'tasks' });
}

export async function getActiveQueue(userId, options = {}) {
  return getExecutionQueue(userId, options);
}

export async function createTask(userId, taskData) {
  if (!userId) {
    throw new Error('Authenticated user_id is required.');
  }

  const now = new Date().toISOString();
  const taskId = UUID_PATTERN.test(String(taskData.id ?? taskData.remote_id ?? ''))
    ? taskData.id ?? taskData.remote_id
    : createUuid();
  if (__DEV__) {
    if (__DEV__) console.log('[task-create] requested');
    if (__DEV__) console.log('[task-create] generated id', taskId);
  }
  const payload = {
    ...taskData,
    id: taskId,
    user_id: userId,
    status: taskData.status ?? 'active',
    created_at: taskData.created_at ?? now,
  };

  const local = await saveLocalItem(LOCAL_COLLECTIONS.tasks, userId, payload, {
    local_id: taskId,
    remote_id: taskId,
    prefix: 'task',
  });
  if (__DEV__) {
    if (__DEV__) console.log('[task-create] local save success id', taskId);
  }
  await enqueueSyncOperation({
    type: 'create_task',
    entity: 'task',
    local_id: local.local_id,
    remote_id: taskId,
    payload,
  });
  void processSyncQueue();

  return materializeLocalItem(local);
}

export async function createTasks(userId, tasks) {
  const created = [];
  for (const task of tasks) {
    created.push(await createTask(userId, task));
  }
  return created;
}

async function getLocalTask(taskId, userId) {
  return findLocalItem(LOCAL_COLLECTIONS.tasks, taskId, userId);
}

export async function updateTask(taskId, userId, updates) {
  const existing = await getLocalTask(taskId, userId);
  let local = existing;

  if (!local) {
    try {
      const { data } = await supabase
        .from('tasks')
        .select('*')
        .eq('id', taskId)
        .eq('user_id', userId)
        .maybeSingle();

      if (data) {
        local = await saveLocalItem(LOCAL_COLLECTIONS.tasks, userId, data, {
          local_id: data.id,
          remote_id: data.id,
          sync_status: 'synced',
          prefix: 'task',
        });
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[tasks] cloud task lookup failed:', error?.message ?? error);
      }
    }
  }

  if (!local) {
    throw new Error('Task not found on this device.');
  }

  const updated = await updateLocalItem(LOCAL_COLLECTIONS.tasks, local.local_id, userId, updates);
  await enqueueSyncOperation({
    type: 'update_task',
    entity: 'task',
    local_id: updated.local_id,
    remote_id: updated.remote_id,
    payload: updates,
  });
  void processSyncQueue();

  const materialized = materializeLocalItem(updated);
  if (taskReminderTimingChanged(updates) || isTaskInactiveStatus(updates.status)) {
    cancelTaskReminders(materialized, taskId);
  }

  return materialized;
}

export async function deleteTask(taskId, userId) {
  const local =
    (await getLocalTask(taskId, userId)) ??
    (await saveLocalItem(
      LOCAL_COLLECTIONS.tasks,
      userId,
      { id: taskId, user_id: userId, status: 'archived' },
      { local_id: taskId, remote_id: taskId, sync_status: 'synced', prefix: 'task' },
    ));
  const deleted = await softDeleteLocalItem(LOCAL_COLLECTIONS.tasks, local.local_id, userId);
  await enqueueSyncOperation({
    type: 'delete_task',
    entity: 'task',
    local_id: deleted.local_id,
    remote_id: deleted.remote_id ?? taskId,
    payload: { user_id: userId },
  });
  void processSyncQueue();

  cancelTaskReminders(deleted, taskId);
  return materializeLocalItem(deleted);
}

export async function updateMomentum(userId, event) {
  const eventType = typeof event === 'string' ? event : event?.type ?? event?.event_type;
  const delta = MOMENTUM_EVENTS[eventType] ?? 0;
  const session = await getSessionState(userId);
  const momentum = clamp(session.momentum + delta, 0, 100);

  await supabase
    .from('behavioral_profiles')
    .update({ momentum_avg: momentum, last_updated: new Date().toISOString() })
    .eq('user_id', userId)
    .then(({ error }) => {
      if (error) {
        throw error;
      }
    })
    .catch((error) => {
      if (__DEV__) {
        console.warn('[tasks] momentum cloud update queued by future events:', error?.message ?? error);
      }
    });

  return momentum;
}

export async function completeTask(taskId, userId) {
  if (isRhythmInstanceId(taskId)) {
    const rhythmId = parseRhythmInstanceId(taskId);
    const dueKey = parseRhythmInstanceDueKey(taskId);
    if (!rhythmId) {
      throw new Error('Rhythm instance is missing a rhythm id.');
    }

    const existingRhythm = (await getRhythms(userId).catch(() => []))
      .find((item) => item.id === rhythmId || item.remote_id === rhythmId || item.local_id === rhythmId);
    const completionDueKey = dueKey ?? (existingRhythm ? getRhythmDueKey(existingRhythm) : null);
    if (
      existingRhythm?.last_completed_due_key &&
      existingRhythm.last_completed_due_key === completionDueKey
    ) {
      return { ok: true, rhythm: existingRhythm, alreadyCompleted: true };
    }

    const momentum = await updateMomentum(userId, 'task_completed');
    const rhythm = await completeRhythm(rhythmId, userId, completionDueKey);
    if (rhythm?.already_completed) {
      return { ok: true, momentum, rhythm, alreadyCompleted: true };
    }

    await trackEvent(
      'rhythm_completed',
      {
        task_id: null,
        task_category: rhythm?.category ?? 'rhythm',
        difficulty_level: difficultyFromRhythm(rhythm),
        momentum_at_event: momentum,
      },
      userId,
    );

    return { ok: true, momentum, rhythm };
  }

  const localTask = await getLocalTask(taskId, userId);
  let existingTask = materializeLocalItem(localTask);
  if (!existingTask) {
    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .eq('id', taskId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    existingTask = data;
  }

  if (existingTask && isTaskCompleteStatus(existingTask.status)) {
    cancelTaskReminders(existingTask, taskId);
    return { ok: true, task: existingTask, alreadyCompleted: true };
  }

  const momentum = await updateMomentum(userId, 'task_completed');
  const task = await updateTask(taskId, userId, {
    status: 'completed',
    completed_at: new Date().toISOString(),
  });
  cancelTaskReminders(task, taskId);

  await trackEvent(
    'task_completed',
    {
      task_id: asRemoteTaskId(task, taskId),
      task_category: task?.category ?? null,
      difficulty_level: task?.difficulty ?? null,
      momentum_at_event: momentum,
    },
    userId,
  );

  return { ok: true, momentum };
}

export async function skipTask(taskId, userId) {
  if (isRhythmInstanceId(taskId)) {
    const rhythmId = parseRhythmInstanceId(taskId);
    let rhythm = null;
    try {
      rhythm = (await getRhythms(userId)).find(
        (item) => item.id === rhythmId || item.remote_id === rhythmId || item.local_id === rhythmId,
      );
    } catch (error) {
      if (__DEV__) {
        console.warn('[tasks] rhythm skip lookup failed:', error?.message ?? error);
      }
    }
    const nextDeferCount = (rhythm?.defer_count ?? rhythm?.skip_count ?? 0) + 1;
    const timing = rhythm ? getRhythmTimingState(rhythm) : { state: 'eligible' };
    const momentum = await updateMomentum(userId, 'task_skipped');
    if (rhythmId) {
      await updateRhythm(rhythmId, userId, { defer_count: nextDeferCount }).catch((error) => {
        if (__DEV__) {
          console.warn('[tasks] rhythm defer update failed:', error?.message ?? error);
        }
      });
    }
    await trackEvent(
      'rhythm_skipped',
      {
        task_id: null,
        task_category: 'rhythm',
        difficulty_level: null,
        momentum_at_event: momentum,
        consecutive_skips_at_event: nextDeferCount,
      },
      userId,
    );

    const shouldDefer =
      timing.state === 'eligible' || timing.state === 'due' || timing.state === 'overdue';
    return {
      ok: true,
      momentum,
      rhythmId,
      timingState: timing.state,
      deferredUntil: shouldDefer
        ? new Date(Date.now() + 10 * 60 * 1000).toISOString()
        : null,
      message: shouldDefer ? 'Deferred for 10 minutes.' : null,
    };
  }

  const localTask = await getLocalTask(taskId, userId);
  let task = materializeLocalItem(localTask);
  if (!task) {
    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .eq('id', taskId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    task = data;
  }
  if (task && isTaskInactiveStatus(task.status)) {
    return { ok: true, task, skipped: false };
  }

  const nextSkipCount = (task?.skip_count ?? 0) + 1;
  const momentum = await updateMomentum(userId, 'task_skipped');
  await updateTask(taskId, userId, { skip_count: nextSkipCount });

  await trackEvent(
    'task_skipped',
    {
      task_id: asRemoteTaskId(task, taskId),
      task_category: task?.category ?? null,
      difficulty_level: task?.difficulty ?? null,
      momentum_at_event: momentum,
      consecutive_skips_at_event: nextSkipCount,
    },
    userId,
  );

  return { ok: true, momentum };
}
