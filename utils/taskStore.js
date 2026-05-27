import { createTask, createTasks } from './taskManager';

const DEFAULT_TASK = {
  category: 'focus',
  importance: 'a_lot',
  difficulty: '3',
  preferred_time: 'anytime',
  status: 'active',
  is_actionable: true,
};

function cleanNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function stripDraftIdentity(draft = {}) {
  const draftFields = { ...draft };
  delete draftFields.id;
  delete draftFields.local_id;
  delete draftFields.remote_id;
  delete draftFields.sync_status;
  delete draftFields.sync_error;
  delete draftFields.deleted_at;
  delete draftFields.last_sync_attempt_at;
  return draftFields;
}

export function normalizeTaskDraft(draft = {}, options = {}) {
  const now = new Date().toISOString();
  const draftFields = stripDraftIdentity(draft);
  const title = String(draftFields.title ?? '').trim();
  return {
    ...DEFAULT_TASK,
    ...draftFields,
    title,
    category: draftFields.category ?? DEFAULT_TASK.category,
    importance: draftFields.importance ?? draftFields.priority ?? DEFAULT_TASK.importance,
    difficulty: String(draftFields.difficulty ?? DEFAULT_TASK.difficulty),
    status: draftFields.status ?? DEFAULT_TASK.status,
    estimated_minutes: cleanNumber(draftFields.estimated_minutes),
    preferred_time: draftFields.preferred_time ?? DEFAULT_TASK.preferred_time,
    due_date: draftFields.due_date ?? null,
    due_time: draftFields.due_time ?? null,
    type: draftFields.type ?? (draftFields.estimated_minutes ? `estimate_${draftFields.estimated_minutes}` : null),
    source: options.source ?? draftFields.source ?? 'unknown',
    created_at: draftFields.created_at ?? now,
    is_actionable: draftFields.is_actionable ?? DEFAULT_TASK.is_actionable,
    non_actionable_reason: draftFields.non_actionable_reason ?? null,
    original_text: draftFields.original_text ?? null,
  };
}

export async function createTaskFromDraft(draft, options = {}) {
  const userId = options.userId;
  const payload = normalizeTaskDraft(draft, options);
  if (!payload.title) {
    throw new Error('Task title is required.');
  }

  if (__DEV__) console.log('[task-create] createTaskFromDraft called');
  const created = await createTask(userId, payload);
  if (__DEV__) {
    if (__DEV__) console.log('[sync] task saved', {
      local: true,
      remoteQueuedOrSaved: true,
      source: payload.source,
    });
  }
  return created;
}

export async function createTasksFromDrafts(drafts = [], options = {}) {
  const payloads = drafts.map((draft) => normalizeTaskDraft(draft, options)).filter((draft) => draft.title);
  const created = await createTasks(options.userId, payloads);
  if (__DEV__) {
    payloads.forEach((payload) => {
      if (__DEV__) console.log('[sync] task saved', {
        local: true,
        remoteQueuedOrSaved: true,
        source: payload.source,
      });
    });
  }
  return created;
}
