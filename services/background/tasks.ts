import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

export const BACKGROUND_SYNC_TASK = 'drome-background-sync';

let taskRegistered = false;

function shouldSkipBackgroundRegistration(): boolean {
  if (Platform.OS === 'web') {
    return true;
  }
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

/**
 * Registers periodic background sync. Skipped on web and Expo Go (no UIBackgroundModes).
 * expo-background-fetch is deprecated; we'll migrate to expo-background-task after dev builds stabilize.
 *
 * Loads native modules lazily so Expo Go doesn't run deprecated code or spam warnings at startup.
 */
export async function registerBackgroundSync(): Promise<void> {
  if (shouldSkipBackgroundRegistration()) {
    return;
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');

    if (!taskRegistered) {
      TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
        return BackgroundFetch.BackgroundFetchResult.NoData;
      });
      taskRegistered = true;
    }

    const status = await BackgroundFetch.getStatusAsync();

    if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
      return;
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK);
    if (isRegistered) {
      return;
    }

    await BackgroundFetch.registerTaskAsync(BACKGROUND_SYNC_TASK, {
      minimumInterval: 60 * 15,
      stopOnTerminate: false,
      startOnBoot: true,
    });
  } catch (error) {
    if (__DEV__) {
      console.warn('[background] registerBackgroundSync skipped:', error);
    }
  }
}
