import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';

import { trackEvent } from './analytics';
import { isOnline as getNetworkOnline } from './networkStatus';
import { CACHE_WRITE_QUEUE_KEY, EVENT_QUEUE_KEY } from './sync';
import { getLocalItems, getSyncQueue, LOCAL_COLLECTIONS } from './localStore';

const LAST_SYNC_AT_KEY = 'drome_last_sync_at';
const LAST_SYNC_ERROR_KEY = 'drome_last_sync_error';
const STATUS_LISTENERS = new Set();

let isSyncing = false;

function bucketPendingCount(count) {
  const value = Number(count ?? 0);
  if (value <= 0) return '0';
  if (value === 1) return '1';
  if (value <= 5) return '2_5';
  if (value <= 20) return '6_20';
  return '20_plus';
}

async function readJsonArray(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync-status] queue read skipped:', error?.message ?? error);
    }
    return [];
  }
}

function isPendingRecord(record) {
  return record?.sync_status && record.sync_status !== 'synced';
}

function isPendingOperation(operation) {
  return operation?.status !== 'synced';
}

function isUnsyncedQueueItem(item) {
  return item?.synced !== true;
}

function latestIso(values = []) {
  const latest = values
    .map((value) => {
      const time = new Date(value ?? 0).getTime();
      return Number.isFinite(time) ? time : 0;
    })
    .filter((time) => time > 0)
    .sort((a, b) => b - a)[0];

  return latest ? new Date(latest).toISOString() : null;
}

export async function getPendingSyncCounts() {
  try {
    const [
      syncQueue,
      eventQueue,
      cacheWriteQueue,
      localTasks,
      localRhythms,
      localEvents,
      localCorrections,
    ] = await Promise.all([
      getSyncQueue().catch(() => []),
      readJsonArray(EVENT_QUEUE_KEY),
      readJsonArray(CACHE_WRITE_QUEUE_KEY),
      getLocalItems(LOCAL_COLLECTIONS.tasks, null, { includeDeleted: true }).catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.rhythms, null, { includeDeleted: true }).catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.behavioralEvents, null, { includeDeleted: true }).catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.classificationCorrections, null, { includeDeleted: true }).catch(() => []),
    ]);

    const pendingTaskOperations = syncQueue.filter(
      (operation) => operation.entity === 'task' && isPendingOperation(operation),
    ).length;
    const pendingRhythmOperations = syncQueue.filter(
      (operation) => operation.entity === 'rhythm' && isPendingOperation(operation),
    ).length;
    const pendingEventOperations = syncQueue.filter(
      (operation) => operation.entity === 'behavioral_event' && isPendingOperation(operation),
    ).length;
    const pendingCorrectionOperations = syncQueue.filter(
      (operation) => operation.entity === 'classification_correction' && isPendingOperation(operation),
    ).length;

    return {
      pendingTasks: Math.max(pendingTaskOperations, localTasks.filter(isPendingRecord).length),
      pendingEvents: Math.max(
        pendingEventOperations,
        eventQueue.filter(isUnsyncedQueueItem).length,
        localEvents.filter(isPendingRecord).length,
      ),
      pendingCorrections: Math.max(
        pendingCorrectionOperations,
        localCorrections.filter(isPendingRecord).length,
      ),
      pendingCacheWrites: cacheWriteQueue.filter(isUnsyncedQueueItem).length,
      pendingFlowStates: 0,
      pendingRhythms: Math.max(pendingRhythmOperations, localRhythms.filter(isPendingRecord).length),
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[sync-status] pending counts skipped:', error?.message ?? error);
    }
    return {
      pendingTasks: 0,
      pendingEvents: 0,
      pendingCorrections: 0,
      pendingCacheWrites: 0,
      pendingFlowStates: 0,
      pendingRhythms: 0,
    };
  }
}

export async function getDevSyncDebugSnapshot(userId = null, options = {}) {
  if (!__DEV__) {
    return null;
  }

  try {
    const [syncQueue, localTasks, localRhythms, lastSyncAt, lastError] = await Promise.all([
      getSyncQueue().catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.tasks, userId, { includeDeleted: true }).catch(() => []),
      getLocalItems(LOCAL_COLLECTIONS.rhythms, userId, { includeDeleted: true }).catch(() => []),
      AsyncStorage.getItem(LAST_SYNC_AT_KEY).catch(() => null),
      AsyncStorage.getItem(LAST_SYNC_ERROR_KEY).catch(() => null),
    ]);

    const pendingOperations = syncQueue.filter(isPendingOperation);
    const failedOperations = syncQueue.filter((operation) => operation?.status === 'failed');
    const pendingTasks = localTasks.filter(isPendingRecord);
    const pendingRhythms = localRhythms.filter(isPendingRecord);
    const failedTasks = localTasks.filter((item) => item?.sync_status === 'failed');
    const failedRhythms = localRhythms.filter((item) => item?.sync_status === 'failed');
    const lastSyncAttemptAt = latestIso([
      ...syncQueue.map((operation) => operation?.last_attempt_at),
      ...localTasks.map((item) => item?.last_sync_attempt_at),
      ...localRhythms.map((item) => item?.last_sync_attempt_at),
      lastSyncAt,
    ]);

    const snapshot = {
      pendingSyncOperationCount: pendingOperations.length,
      failedSyncOperationCount: failedOperations.length,
      taskPendingCount: pendingTasks.length,
      taskFailedCount: failedTasks.length,
      rhythmPendingCount: pendingRhythms.length,
      rhythmFailedCount: failedRhythms.length,
      lastSyncAttemptAt,
      lastSyncAt,
      lastError,
      isSyncing,
    };

    if (options.log === true) {
      console.log('[sync-cert] debug snapshot', snapshot);
    }

    return snapshot;
  } catch (error) {
    console.warn('[sync-cert] debug snapshot failed:', error?.message ?? error);
    return null;
  }
}

export async function getSyncStatus() {
  const [lastSyncAt, lastError, counts] = await Promise.all([
    AsyncStorage.getItem(LAST_SYNC_AT_KEY).catch(() => null),
    AsyncStorage.getItem(LAST_SYNC_ERROR_KEY).catch(() => null),
    getPendingSyncCounts(),
  ]);

  return {
    lastSyncAt,
    isSyncing,
    lastError,
    ...counts,
  };
}

async function notifySyncStatus() {
  const status = await getSyncStatus();
  STATUS_LISTENERS.forEach((callback) => {
    try {
      callback(status);
    } catch (error) {
      if (__DEV__) {
        console.warn('[sync-status] listener skipped:', error?.message ?? error);
      }
    }
  });
  return status;
}

export async function setLastSyncAt(date = new Date()) {
  await AsyncStorage.setItem(LAST_SYNC_AT_KEY, new Date(date).toISOString());
  await notifySyncStatus();
}

export async function setSyncError(errorCode = 'sync_failed') {
  await AsyncStorage.setItem(LAST_SYNC_ERROR_KEY, String(errorCode));
  await notifySyncStatus();
}

export async function clearSyncError() {
  await AsyncStorage.removeItem(LAST_SYNC_ERROR_KEY);
  await notifySyncStatus();
}

export function subscribeToSyncStatus(callback) {
  STATUS_LISTENERS.add(callback);
  void getSyncStatus().then(callback).catch(() => {});
  return () => {
    STATUS_LISTENERS.delete(callback);
  };
}

export async function forceSyncNow(source = 'manual') {
  const pendingBefore = await getPendingSyncCounts();
  const pendingCount = Object.values(pendingBefore).reduce((sum, value) => sum + Number(value ?? 0), 0);

  if (isSyncing) {
    return { ok: false, reason: 'already_syncing', status: await getSyncStatus() };
  }

  const online = await getNetworkOnline();
  if (!online) {
    trackEvent(source === 'manual' ? 'sync_manual_failed' : 'sync_auto_failed', {
      source,
      pending_count_bucket: bucketPendingCount(pendingCount),
    });
    return { ok: false, reason: 'offline', status: await getSyncStatus() };
  }

  isSyncing = true;
  await notifySyncStatus();
  if (source === 'manual') {
    trackEvent('sync_manual_started', {
      source,
      pending_count_bucket: bucketPendingCount(pendingCount),
    });
  }

  try {
    const { processSyncQueue, pruneQueues, pruneSyncQueue, syncCacheWriteQueue, syncEventQueue } =
      await import('./sync');
    const [eventResult, cacheResult, queueResult] = await Promise.all([
      syncEventQueue(),
      syncCacheWriteQueue(),
      processSyncQueue(),
    ]);
    await Promise.all([pruneSyncQueue(), pruneQueues()]);
    const ok = eventResult.ok !== false && cacheResult.ok !== false && queueResult.ok !== false;

    if (!ok) {
      throw new Error('sync_failed');
    }

    await clearSyncError();
    await setLastSyncAt(new Date());
    trackEvent(source === 'manual' ? 'sync_manual_completed' : 'sync_auto_completed', {
      source,
      pending_count_bucket: bucketPendingCount(pendingCount),
    });
    return {
      ok: true,
      reason: null,
      synced:
        Number(eventResult.synced ?? 0) +
        Number(cacheResult.synced ?? 0) +
        Number(queueResult.synced ?? 0),
      status: await getSyncStatus(),
    };
  } catch (error) {
    await setSyncError('sync_failed');
    trackEvent(source === 'manual' ? 'sync_manual_failed' : 'sync_auto_failed', {
      source,
      pending_count_bucket: bucketPendingCount(pendingCount),
    });
    if (__DEV__) {
      console.warn('[sync-status] force sync failed:', error?.message ?? error);
    }
    return { ok: false, reason: 'sync_failed', status: await getSyncStatus() };
  } finally {
    isSyncing = false;
    await notifySyncStatus();
  }
}

export function initReconnectSyncTrigger() {
  let wasOnline = true;
  let lastRunAt = 0;

  return NetInfo.addEventListener((state) => {
    const online = Boolean(state?.isConnected && state?.isInternetReachable !== false);
    if (online && !wasOnline && Date.now() - lastRunAt > 60 * 1000) {
      lastRunAt = Date.now();
      void forceSyncNow('reconnect');
    }
    wasOnline = online;
  });
}
