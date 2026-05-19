import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { addToEventQueue } from './sync';
import { supabase } from './supabase';
import { trackNotificationSent, trackNotificationTapped } from './analytics';

const DENIAL_KEY = 'notification_permission_denied_at';
const DENIAL_SESSION_KEY = 'notification_permission_denied_session_count';
const SESSION_COUNT_KEY = 'app_session_count';
const LAST_NUDGE_KEY = 'last_push_nudge_at';
const DAILY_CHECK_TASK = 'drome-daily-notification-check';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

let notificationResponseSubscription = null;
let dailyCheckTaskDefined = false;
let dailyCheckRegistered = false;
let didTrackNotificationSession = false;

async function getStoredNumber(key) {
  const raw = await AsyncStorage.getItem(key);
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

async function canAskAgainAfterDenial() {
  const deniedAtRaw = await AsyncStorage.getItem(DENIAL_KEY);
  if (!deniedAtRaw) {
    return true;
  }

  const deniedAt = new Date(deniedAtRaw).getTime();
  const sessionsAtDenial = await getStoredNumber(DENIAL_SESSION_KEY);
  const currentSessions = await getStoredNumber(SESSION_COUNT_KEY);
  const enoughTimePassed = Date.now() - deniedAt >= SEVEN_DAYS_MS;
  const enoughSessionsPassed = currentSessions - sessionsAtDenial >= 3;

  return enoughTimePassed && enoughSessionsPassed;
}

async function trackNotificationSession() {
  if (didTrackNotificationSession) {
    return;
  }

  didTrackNotificationSession = true;
  try {
    const currentSessions = await getStoredNumber(SESSION_COUNT_KEY);
    await AsyncStorage.setItem(SESSION_COUNT_KEY, String(currentSessions + 1));
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] session count skipped:', error?.message ?? error);
    }
  }
}

function getProjectId() {
  return (
    Constants.expoConfig?.extra?.eas?.projectId ??
    Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.projectId ??
    null
  );
}

function isPeakHour(userProfile, hour) {
  const peakHours = userProfile?.peak_hours;
  if (Array.isArray(peakHours)) {
    return peakHours.map(Number).includes(hour);
  }
  if (typeof peakHours === 'string') {
    return peakHours
      .split(',')
      .map((item) => Number(item.trim()))
      .includes(hour);
  }
  return false;
}

async function getDueTask(userId) {
  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .lte('due_date', new Date().toISOString())
    .order('due_date', { ascending: true })
    .limit(1);

  if (error) {
    throw error;
  }

  return data?.[0] ?? null;
}

async function getFallbackTask(userId) {
  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
    .limit(1);

  if (error) {
    throw error;
  }

  return data?.[0] ?? null;
}

async function getLastActiveAt(userId) {
  const { data, error } = await supabase
    .from('users')
    .select('last_active_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data?.last_active_at ?? null;
}

async function hasRecentNudge(userId) {
  const lastNudgeRaw = await AsyncStorage.getItem(`${LAST_NUDGE_KEY}_${userId}`);
  if (!lastNudgeRaw) {
    return false;
  }

  return Date.now() - new Date(lastNudgeRaw).getTime() < FOUR_HOURS_MS;
}

async function markNudgeSent(userId) {
  await AsyncStorage.setItem(`${LAST_NUDGE_KEY}_${userId}`, new Date().toISOString());
}

function shouldSkipBackgroundRegistration() {
  if (Platform.OS === 'web') {
    return true;
  }
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

export async function requestNotificationPermission() {
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) {
      return true;
    }

    const isDenied = current.status === 'denied' || current.canAskAgain === false;
    if (isDenied && !(await canAskAgainAfterDenial())) {
      return false;
    }

    const next = await Notifications.requestPermissionsAsync();
    if (!next.granted) {
      await AsyncStorage.setItem(DENIAL_KEY, new Date().toISOString());
      await AsyncStorage.setItem(
        DENIAL_SESSION_KEY,
        String(await getStoredNumber(SESSION_COUNT_KEY)),
      );
      return false;
    }

    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] permission request skipped:', error?.message ?? error);
    }
    return false;
  }
}

export async function registerPushToken(userId) {
  if (!userId) {
    return { ok: false, message: 'Missing user id.' };
  }

  try {
    const permissions = await Notifications.getPermissionsAsync();
    if (!permissions.granted) {
      return { ok: false, message: 'Notification permission is not granted.' };
    }

    const projectId = getProjectId();
    const tokenResponse = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const pushToken = tokenResponse.data;

    const { error } = await supabase
      .from('users')
      .update({ push_token: pushToken })
      .eq('id', userId);

    if (error) {
      throw error;
    }

    return { ok: true, pushToken };
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] push token registration skipped:', error?.message ?? error);
    }
    return { ok: false, message: error?.message ?? 'Could not register push token.' };
  }
}

export async function shouldSendNudge(userId, userProfile = null) {
  if (!userId) {
    return false;
  }

  try {
    if (await hasRecentNudge(userId)) {
      return false;
    }

    const currentHour = new Date().getHours();
    const lastActiveAt = await getLastActiveAt(userId);
    const inactiveFor30 =
      lastActiveAt && Date.now() - new Date(lastActiveAt).getTime() >= 30 * 60 * 1000;
    // TODO: Replace app inactivity fallback with true phone idle signal if Expo exposes it safely.
    const dueTask = await getDueTask(userId);
    const inPeakHour = isPeakHour(userProfile, currentHour);

    return Boolean(inactiveFor30 || dueTask || inPeakHour);
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] shouldSendNudge failed:', error?.message ?? error);
    }
    return false;
  }
}

export function generateNudgeCopy(
  task,
  userProfile = null,
  isPremium = false,
  hour = new Date().getHours(),
) {
  const title = task?.title ?? 'One small thing';

  if (!isPremium) {
    return {
      title: 'DROME',
      body: `${title} is waiting.`,
    };
  }

  if (isPeakHour(userProfile, hour) && (task?.skip_count ?? 0) >= 3) {
    return {
      title: 'DROME',
      body: `Your best hour. ${title} - you've passed on this ${task.skip_count} times.`,
    };
  }

  if (hour >= 22) {
    return {
      title: 'DROME',
      body: 'Still up? One small thing before you sleep.',
    };
  }

  return {
    title: 'DROME',
    body: `${title} is still there.`,
  };
}

async function evaluateAndRequestNudge() {
  const network = await NetInfo.fetch();
  if (!network.isConnected) {
    return false;
  }

  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user?.id;
  if (!userId) {
    return false;
  }

  const [{ data: profile }, task] = await Promise.all([
    supabase.from('behavioral_profiles').select('*').eq('user_id', userId).maybeSingle(),
    getDueTask(userId).catch(() => null),
  ]);

  const userProfile = profile ?? null;
  if (!(await shouldSendNudge(userId, userProfile))) {
    return false;
  }

  const fallbackTask = task ?? (await getFallbackTask(userId).catch(() => null));
  const isPremium =
    userProfile?.subscription === 'premium' ||
    userProfile?.plan === 'premium' ||
    userProfile?.is_premium === true;
  const copy = generateNudgeCopy(fallbackTask, userProfile, isPremium);

  // TODO: Supabase Edge Function should look up push token and call Expo Push API server-side.
  const { error } = await supabase.functions.invoke('send-push-nudge', {
    body: {
      userId,
      taskId: fallbackTask?.id ?? null,
      title: copy.title,
      body: copy.body,
    },
  });

  if (error) {
    throw error;
  }

  await markNudgeSent(userId);
  trackNotificationSent(userId, fallbackTask?.id ?? null, new Date().getHours(), 'daily_check');
  return true;
}

export async function scheduleDailyCheck() {
  if (dailyCheckRegistered || shouldSkipBackgroundRegistration()) {
    return;
  }

  try {
    const BackgroundFetch = await import('expo-background-fetch');
    const TaskManager = await import('expo-task-manager');

    if (!dailyCheckTaskDefined) {
      TaskManager.defineTask(DAILY_CHECK_TASK, async () => {
        try {
          const didSend = await evaluateAndRequestNudge();
          return didSend
            ? BackgroundFetch.BackgroundFetchResult.NewData
            : BackgroundFetch.BackgroundFetchResult.NoData;
        } catch {
          return BackgroundFetch.BackgroundFetchResult.Failed;
        }
      });
      dailyCheckTaskDefined = true;
    }

    const status = await BackgroundFetch.getStatusAsync();
    if (status === BackgroundFetch.BackgroundFetchStatus.Restricted) {
      return;
    }

    const registered = await TaskManager.isTaskRegisteredAsync(DAILY_CHECK_TASK);
    if (!registered) {
      await BackgroundFetch.registerTaskAsync(DAILY_CHECK_TASK, {
        minimumInterval: 60 * 15,
        stopOnTerminate: false,
        startOnBoot: true,
      });
    }

    dailyCheckRegistered = true;
  } catch (error) {
    if (__DEV__) {
      console.warn('[notifications] daily check registration skipped:', error?.message ?? error);
    }
  }
}

export function handleDeepLink(url, router) {
  if (!url || !router) {
    return false;
  }

  const parsed = Linking.parse(url);
  const path = parsed.path ?? '';
  const host = parsed.hostname ?? '';
  const route = host ? `${host}${path ? `/${path}` : ''}` : path;

  if (route.startsWith('task/')) {
    const taskId = route.split('/')[1];
    router.push({
      pathname: '/(app)',
      params: { focusTaskId: taskId },
    });
    return true;
  }

  if (route === 'reentry') {
    router.push('/reentry');
    return true;
  }

  if (route === 'premium') {
    router.push('/premium');
    return true;
  }

  return false;
}

export function initNotificationListeners(router) {
  void trackNotificationSession();

  if (notificationResponseSubscription) {
    return () => {};
  }

  notificationResponseSubscription = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      const content = response.notification.request.content;
      const data = content.data ?? {};
      const taskId = data.taskId ?? data.task_id;

      if (taskId) {
        router.push({
          pathname: '/(app)',
          params: { focusTaskId: String(taskId) },
        });
      } else {
        const route = data.route ?? data.url ?? data.deepLink;
        if (typeof route === 'string') {
          handleDeepLink(route, router);
        }
      }

      const userId = data.userId ?? data.user_id;
      if (userId) {
        trackNotificationTapped(userId, taskId ?? null, data.hoursSinceSent ?? data.hours_since_sent);
        void addToEventQueue({
          event_type: 'notification_tapped',
          task_id: taskId ?? null,
          user_id: userId,
        });
      }
    },
  );

  return () => {
    notificationResponseSubscription?.remove();
    notificationResponseSubscription = null;
  };
}
