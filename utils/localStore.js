import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';

export const LOCAL_COLLECTIONS = {
  tasks: 'local_tasks',
  rhythms: 'local_rhythms',
  brainDumps: 'local_brain_dumps',
  behavioralEvents: 'local_behavioral_events',
  classificationCorrections: 'local_classification_corrections',
};

export const SYNC_QUEUE_KEY = 'sync_queue';

export function createLocalId(prefix = 'local') {
  const id =
    typeof Crypto.randomUUID === 'function'
      ? Crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${id}`;
}

async function readJsonArray(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (__DEV__) {
      console.warn(`[localStore] failed to read ${key}:`, error?.message ?? error);
    }
    return [];
  }
}

async function writeJsonArray(key, value) {
  await AsyncStorage.setItem(key, JSON.stringify(Array.isArray(value) ? value : []));
}

export async function getLocalItems(collectionKey, userId = null, { includeDeleted = false } = {}) {
  const items = await readJsonArray(collectionKey);
  return items.filter((item) => {
    const matchesUser = !userId || item.user_id === userId;
    const matchesDeleted = includeDeleted || !item.deleted_at;
    return matchesUser && matchesDeleted;
  });
}

export async function findLocalItem(collectionKey, id, userId = null) {
  const items = await getLocalItems(collectionKey, userId, { includeDeleted: true });
  return (
    items.find(
      (item) =>
        item.local_id === id ||
        item.remote_id === id ||
        item.data?.id === id ||
        item.data?.local_id === id,
    ) ?? null
  );
}

export function materializeLocalItem(item) {
  if (!item) {
    return null;
  }

  return {
    ...(item.data ?? {}),
    id: item.remote_id ?? item.data?.id ?? item.local_id,
    local_id: item.local_id,
    remote_id: item.remote_id ?? null,
    sync_status: item.sync_status,
    deleted_at: item.deleted_at ?? null,
    last_sync_attempt_at: item.last_sync_attempt_at ?? null,
    sync_error: item.sync_error ?? null,
  };
}

export async function saveLocalItem(collectionKey, userId, data, options = {}) {
  if (!userId) {
    throw new Error('Authenticated user_id is required for local save.');
  }

  const now = new Date().toISOString();
  const localId = options.local_id ?? data?.local_id ?? createLocalId(options.prefix ?? 'local');
  const record = {
    local_id: localId,
    remote_id: options.remote_id ?? data?.remote_id ?? data?.id ?? null,
    user_id: userId,
    data: {
      ...data,
      user_id: userId,
    },
    sync_status: options.sync_status ?? 'pending',
    created_at: options.created_at ?? data?.created_at ?? now,
    updated_at: now,
    deleted_at: options.deleted_at ?? data?.deleted_at ?? null,
    last_sync_attempt_at: options.last_sync_attempt_at ?? null,
    sync_error: options.sync_error ?? null,
  };

  const items = await readJsonArray(collectionKey);
  const nextItems = [
    ...items.filter((item) => {
      const sameLocal = item.local_id === localId;
      const sameRemote = record.remote_id && item.remote_id === record.remote_id;
      return !sameLocal && !sameRemote;
    }),
    record,
  ];
  await writeJsonArray(collectionKey, nextItems);
  return record;
}

export async function updateLocalItem(collectionKey, id, userId, patch, options = {}) {
  const items = await readJsonArray(collectionKey);
  const now = new Date().toISOString();
  let updated = null;

  const nextItems = items.map((item) => {
    const matches =
      item.local_id === id ||
      item.remote_id === id ||
      item.data?.id === id ||
      item.data?.local_id === id;

    if (!matches || (userId && item.user_id !== userId)) {
      return item;
    }

    updated = {
      ...item,
      data: {
        ...(item.data ?? {}),
        ...patch,
      },
      sync_status: options.sync_status ?? 'pending',
      updated_at: now,
      deleted_at: options.deleted_at ?? item.deleted_at ?? patch.deleted_at ?? null,
      sync_error: options.sync_error ?? null,
    };
    return updated;
  });

  if (!updated) {
    throw new Error('Local item not found.');
  }

  await writeJsonArray(collectionKey, nextItems);
  return updated;
}

export async function markLocalSynced(collectionKey, localId, remoteId, remoteData = {}) {
  const items = await readJsonArray(collectionKey);
  const now = new Date().toISOString();
  let updated = null;

  const nextItems = items.map((item) => {
    if (item.local_id !== localId) {
      return item;
    }

    updated = {
      ...item,
      remote_id: remoteId ?? item.remote_id,
      data: {
        ...(item.data ?? {}),
        ...remoteData,
        id: remoteId ?? remoteData?.id ?? item.remote_id ?? item.data?.id ?? item.local_id,
      },
      sync_status: 'synced',
      updated_at: now,
      last_sync_attempt_at: now,
      sync_error: null,
    };
    return updated;
  });

  await writeJsonArray(collectionKey, nextItems);
  return updated;
}

export async function markLocalFailed(collectionKey, localId, error) {
  const items = await readJsonArray(collectionKey);
  const now = new Date().toISOString();
  const nextItems = items.map((item) =>
    item.local_id === localId
      ? {
          ...item,
          sync_status: 'failed',
          last_sync_attempt_at: now,
          sync_error: error?.message ?? String(error ?? 'Sync failed.'),
        }
      : item,
  );
  await writeJsonArray(collectionKey, nextItems);
}

export async function softDeleteLocalItem(collectionKey, id, userId) {
  return updateLocalItem(
    collectionKey,
    id,
    userId,
    {
      status: 'archived',
      deleted_at: new Date().toISOString(),
    },
    { deleted_at: new Date().toISOString() },
  );
}

export async function getSyncQueue() {
  return readJsonArray(SYNC_QUEUE_KEY);
}

export async function writeSyncQueue(queue) {
  await writeJsonArray(SYNC_QUEUE_KEY, queue);
}

export async function enqueueSyncOperation(operation) {
  const now = new Date().toISOString();
  const nextOperation = {
    id: operation.id ?? createLocalId('sync'),
    type: operation.type,
    entity: operation.entity,
    local_id: operation.local_id,
    remote_id: operation.remote_id ?? null,
    payload: operation.payload ?? {},
    attempt_count: operation.attempt_count ?? 0,
    status: operation.status ?? 'pending',
    created_at: operation.created_at ?? now,
    last_attempt_at: operation.last_attempt_at ?? null,
    error: operation.error ?? null,
  };

  const queue = await getSyncQueue();
  const duplicatePending = queue.find(
    (item) =>
      item.status !== 'synced' &&
      item.type === nextOperation.type &&
      (item.local_id === nextOperation.local_id ||
        (nextOperation.remote_id && item.remote_id === nextOperation.remote_id) ||
        (nextOperation.payload?.id && item.payload?.id === nextOperation.payload.id)),
  );

  if (duplicatePending) {
    if (nextOperation.type.startsWith('update_')) {
      const mergedOperation = {
        ...duplicatePending,
        payload: {
          ...(duplicatePending.payload ?? {}),
          ...(nextOperation.payload ?? {}),
        },
        status: 'pending',
        error: null,
      };
      await writeSyncQueue(
        queue.map((item) => (item.id === duplicatePending.id ? mergedOperation : item)),
      );
      return mergedOperation;
    }

    if (__DEV__ && nextOperation.type === 'create_task') {
      if (__DEV__) console.log('[task-sync] skipped duplicate queued create_task id', nextOperation.remote_id ?? nextOperation.payload?.id ?? null);
    }
    return duplicatePending;
  }

  if (__DEV__ && nextOperation.type === 'create_task') {
    if (__DEV__) console.log('[task-sync] queued create_task id', nextOperation.remote_id ?? nextOperation.payload?.id ?? null);
  }
  await writeSyncQueue([...queue, nextOperation]);
  return nextOperation;
}

export async function updateSyncOperation(operationId, patch) {
  const queue = await getSyncQueue();
  const nextQueue = queue.map((item) =>
    item.id === operationId ? { ...item, ...patch } : item,
  );
  await writeSyncQueue(nextQueue);
}

export async function saveBrainDump(userId, data) {
  const local = await saveLocalItem(LOCAL_COLLECTIONS.brainDumps, userId, data, {
    prefix: 'brain_dump',
  });
  await enqueueSyncOperation({
    type: 'create_brain_dump',
    entity: 'brain_dump',
    local_id: local.local_id,
    payload: data,
  });
  return local;
}
