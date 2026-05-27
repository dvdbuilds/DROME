import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import {
  getLowestDifficultyTask,
  getReentryState,
  handleReentryMomentumIfNeeded,
  markReentrySeen,
  setLastActiveAt,
  trackReentryEvent,
} from '@/utils/reentry';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.82)',
  border: 'rgba(255, 255, 255, 0.10)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.62)',
  faint: 'rgba(244, 247, 255, 0.36)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  mono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'Consolas' }),
};

function formatTimeAway(hours = 0) {
  if (hours < 1) return 'less than an hour ago';
  if (hours < 24) {
    const rounded = Math.max(1, Math.floor(hours));
    return `${rounded} ${rounded === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.max(1, Math.floor(hours / 24));
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function getTaskTitle(task) {
  const title = String(task?.title ?? '').trim();
  return title || 'One small thing';
}

export default function ReentryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, isLoading } = useAuth();
  const [state, setState] = useState(null);
  const [suggestedTask, setSuggestedTask] = useState(null);
  const [isChoosing, setIsChoosing] = useState(false);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          paddingTop: Math.max(insets.top, 18) + 16,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          paddingHorizontal: 22,
          backgroundColor: UI.bg,
          justifyContent: 'center',
        },
        wordmark: {
          position: 'absolute',
          top: Math.max(insets.top, 18) + 16,
          left: 24,
          fontFamily: TYPE.sans,
          fontSize: 14,
          fontWeight: '600',
          color: UI.text,
          letterSpacing: 1.6,
        },
        panel: {
          paddingVertical: 30,
          paddingHorizontal: 18,
          borderRadius: 22,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
          shadowColor: UI.blue,
          shadowOpacity: 0.12,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 0 },
        },
        iconWrap: {
          width: 46,
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 20,
          backgroundColor: 'rgba(78, 139, 255, 0.10)',
          borderWidth: 1,
          borderColor: 'rgba(134, 183, 255, 0.22)',
          alignSelf: 'center',
        },
        headline: {
          fontFamily: TYPE.sans,
          fontSize: 31,
          lineHeight: 37,
          fontWeight: '400',
          color: UI.text,
          textAlign: 'center',
          letterSpacing: 0,
        },
        body: {
          marginTop: 10,
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 21,
          color: UI.muted,
          textAlign: 'center',
        },
        windowText: {
          marginTop: 16,
          fontFamily: TYPE.mono,
          fontSize: 10,
          lineHeight: 14,
          letterSpacing: 0.4,
          color: UI.faint,
          textAlign: 'center',
          textTransform: 'uppercase',
        },
        suggestionCard: {
          marginTop: 22,
          padding: 14,
          borderRadius: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.08)',
        },
        suggestionLabel: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 13,
          fontWeight: '600',
          color: UI.faint,
          marginBottom: 6,
        },
        suggestionTitle: {
          fontFamily: TYPE.sans,
          fontSize: 16,
          lineHeight: 21,
          color: UI.text,
        },
        primaryButton: {
          height: 52,
          borderRadius: 26,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 24,
          backgroundColor: '#EDF4FF',
          shadowColor: UI.blue,
          shadowOpacity: 0.28,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        primaryText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: '#08111F',
        },
        secondaryButton: {
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 10,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: UI.text,
        },
        subtleButton: {
          alignItems: 'center',
          justifyContent: 'center',
          paddingVertical: 12,
          marginTop: 2,
        },
        subtleText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          color: UI.faint,
        },
      }),
    [insets],
  );

  useEffect(() => {
    if (isLoading) return;
    if (!user?.id) {
      router.replace('/(onboarding)');
      return;
    }

    let cancelled = false;

    async function load() {
      const nextState = await getReentryState(user.id);
      const task = await getLowestDifficultyTask(user.id).catch(() => null);
      if (cancelled) return;
      setState(nextState);
      setSuggestedTask(task);
      trackReentryEvent('reentry_viewed', nextState, { hasSuggestedTask: Boolean(task) });
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [isLoading, router, user?.id]);

  async function finishReentry(destination, eventName) {
    if (!user?.id || isChoosing) return;
    setIsChoosing(true);
    try {
      const nextState = state ?? (await getReentryState(user.id));
      trackReentryEvent(eventName, nextState, { hasSuggestedTask: Boolean(suggestedTask) });
      await markReentrySeen(user.id);
      await handleReentryMomentumIfNeeded(nextState.bucket);
      await setLastActiveAt(new Date(), user.id);
      router.replace(destination);
    } catch (error) {
      if (__DEV__) {
        console.warn('[reentry] finish failed:', error?.message ?? error);
      }
      await markReentrySeen(user.id).catch(() => {});
      await setLastActiveAt(new Date(), user.id).catch(() => {});
      router.replace('/(app)');
    } finally {
      setIsChoosing(false);
    }
  }

  const title = state?.title ?? "You're back.";
  const body = state?.body ?? 'No catch-up needed. Just one thing.';
  const windowCopy = state?.windowCopy ?? 'Your window is still open.';
  const lastActive = formatTimeAway(state?.hoursAway ?? 0);
  const startDestination = suggestedTask?.id
    ? { pathname: '/(app)', params: { focusTaskId: suggestedTask.id } }
    : '/(app)';

  return (
    <View style={stylesThemed.root}>
      <Text style={stylesThemed.wordmark}>DROME</Text>
      <View style={stylesThemed.panel}>
        <View style={stylesThemed.iconWrap}>
          <Feather name="corner-down-right" size={19} color={UI.blue2} />
        </View>
        <Text style={stylesThemed.headline}>{title}</Text>
        <Text style={stylesThemed.body}>{body}</Text>
        <Text style={stylesThemed.windowText}>
          Last active: {lastActive} - {windowCopy}
        </Text>

        {suggestedTask ? (
          <View style={stylesThemed.suggestionCard}>
            <Text style={stylesThemed.suggestionLabel}>Small start</Text>
            <Text style={stylesThemed.suggestionTitle}>{getTaskTitle(suggestedTask)}</Text>
          </View>
        ) : null}

        <Pressable
          style={stylesThemed.primaryButton}
          onPress={() => finishReentry(startDestination, 'reentry_start_small_tapped')}
          disabled={isChoosing}>
          {isChoosing ? (
            <ActivityIndicator color="#08111F" />
          ) : (
            <Text style={stylesThemed.primaryText}>Start small</Text>
          )}
        </Pressable>
        <Pressable
          style={stylesThemed.secondaryButton}
          onPress={() => finishReentry('/(app)', 'reentry_pick_else_tapped')}
          disabled={isChoosing}>
          <Text style={stylesThemed.secondaryText}>Pick something else</Text>
        </Pressable>
        <Pressable
          style={stylesThemed.subtleButton}
          onPress={() => finishReentry('/(app)', 'reentry_dismissed')}
          disabled={isChoosing}>
          <Text style={stylesThemed.subtleText}>Go home</Text>
        </Pressable>
      </View>
    </View>
  );
}
