import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { forceSyncNow } from './syncStatus';

export const BACKGROUND_SYNC_TASK = 'drome-background-sync';

let taskDefined = false;

function shouldSkipBackgroundSync() {
  if (Platform.OS === 'web') return true;
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

export async function isBackgroundSyncAvailable() {
  if (shouldSkipBackgroundSync()) return false;
  try {
    await Promise.all([import('expo-background-fetch'), import('expo-task-manager')]);
    return true;
  } catch {
    return false;
  }
}

export async function registerBackgroundSync() {
  if (!(await isBackgroundSyncAvailable())) {
    return { ok: false, reason: 'unavailable' };
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');

    if (!taskDefined) {
      TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
        const result = await forceSyncNow('background');
        return result.ok
          ? BackgroundFetch.BackgroundFetchResult.NewData
          : BackgroundFetch.BackgroundFetchResult.NoData;
      });
      taskDefined = true;
    }

    const status = await BackgroundFetch.getStatusAsync();
    if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
      return { ok: false, reason: 'restricted' };
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    if (!isRegistered) {
      await BackgroundFetch.registerTaskAsync(BACKGROUND_SYNC_TASK, {
        minimumInterval: 60 * 15,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    }

    return { ok: true, reason: null };
  } catch (error) {
    if (__DEV__) {
      console.warn('[background-sync] registration skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'register_failed' };
  }
}

export async function unregisterBackgroundSync() {
  if (!(await isBackgroundSyncAvailable())) {
    return { ok: false, reason: 'unavailable' };
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');
    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    if (isRegistered) {
      await BackgroundFetch.unregisterTaskAsync(BACKGROUND_SYNC_TASK);
    }
    return { ok: true, reason: null };
  } catch (error) {
    if (__DEV__) {
      console.warn('[background-sync] unregister skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'unregister_failed' };
  }
}
