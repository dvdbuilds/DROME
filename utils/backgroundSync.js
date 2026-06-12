import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { forceSyncNow } from './syncStatus';
import { supabase } from './supabase';
import { refreshWidgetSnapshotForUser } from './widgetSnapshot';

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
        const widgetRefresh = await refreshWidgetSnapshotForBackground();
        return result.ok || widgetRefresh.ok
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

async function refreshWidgetSnapshotForBackground() {
  if (Platform.OS !== 'android') {
    return { ok: false, reason: 'unsupported_platform' };
  }

  try {
    const { data } = await supabase.auth.getSession();
    const userId = data?.session?.user?.id;
    if (!userId) {
      return { ok: false, reason: 'missing_user' };
    }

    return refreshWidgetSnapshotForUser(userId, { source: 'background_sync' });
  } catch (error) {
    if (__DEV__) {
      console.warn('[background-sync] widget refresh skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'widget_refresh_failed' };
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
