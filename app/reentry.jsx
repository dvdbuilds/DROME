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

import { getReentryMessage } from '@/ai/reentry';
import { useAuth } from '@/utils/AuthContext';
import { trackReentryShown } from '@/utils/analytics';
import {
  getHoursSinceLastActive,
  getLastActiveAt,
  getLowestDifficultyTask,
  updateLastActiveAt,
} from '@/utils/reentry';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  border: 'rgba(255, 255, 255, 0.10)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  mono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'Consolas' }),
};

function formatDaysAway(hours) {
  const days = Math.max(1, Math.floor(hours / 24));
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export default function ReentryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, profile, isLoading } = useAuth();
  const [lastActiveLabel, setLastActiveLabel] = useState('');
  const [message, setMessage] = useState({
    headline: "You're back.",
    body: 'No catch-up needed. Just one thing.',
  });
  const [isChoosing, setIsChoosing] = useState(false);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          paddingTop: Math.max(insets.top, 18) + 16,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          paddingHorizontal: 24,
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
          alignItems: 'center',
          paddingVertical: 34,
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
          marginBottom: 22,
          backgroundColor: 'rgba(78, 139, 255, 0.10)',
          borderWidth: 1,
          borderColor: 'rgba(134, 183, 255, 0.22)',
        },
        headline: {
          fontFamily: TYPE.sans,
          fontSize: 32,
          lineHeight: 38,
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
          maxWidth: 260,
        },
        lastActive: {
          marginTop: 18,
          fontFamily: TYPE.mono,
          fontSize: 10,
          lineHeight: 14,
          letterSpacing: 0.4,
          color: UI.faint,
          textTransform: 'uppercase',
        },
        button: {
          height: 52,
          borderRadius: 26,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 30,
          alignSelf: 'stretch',
          backgroundColor: '#EDF4FF',
          shadowColor: UI.blue,
          shadowOpacity: 0.28,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        buttonText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: '#08111F',
        },
      }),
    [insets],
  );

  useEffect(() => {
    if (isLoading) {
      return;
    }

    if (!user?.id) {
      router.replace('/(onboarding)');
      return;
    }

    let cancelled = false;

    async function loadReentryState() {
      const [lastActiveAt, nextMessage] = await Promise.all([
        getLastActiveAt(user.id),
        getReentryMessage({
          isPremium:
            profile?.subscription === 'premium' ||
            profile?.plan === 'premium' ||
            profile?.is_premium === true,
        }),
      ]);

      if (cancelled) {
        return;
      }

      setMessage(nextMessage);
      const hoursAway = getHoursSinceLastActive(lastActiveAt);
      setLastActiveLabel(formatDaysAway(hoursAway));
      trackReentryShown(user.id, Math.max(1, Math.floor(hoursAway / 24)));
    }

    void loadReentryState();

    return () => {
      cancelled = true;
    };
  }, [isLoading, profile?.is_premium, profile?.plan, profile?.subscription, router, user?.id]);

  async function onPickSmall() {
    if (!user?.id || isChoosing) {
      return;
    }

    setIsChoosing(true);

    try {
      const [task] = await Promise.all([
        getLowestDifficultyTask(user.id),
        updateLastActiveAt(user.id),
      ]);

      router.replace({
        pathname: '/(app)',
        params: task?.id ? { focusTaskId: task.id } : undefined,
      });
    } catch (error) {
      if (__DEV__) {
        console.warn('[reentry] pick small failed:', error?.message ?? error);
      }
      await updateLastActiveAt(user.id).catch(() => {});
      router.replace('/(app)');
    } finally {
      setIsChoosing(false);
    }
  }

  return (
    <View style={stylesThemed.root}>
      <Text style={stylesThemed.wordmark}>DROME</Text>
      <View style={stylesThemed.panel}>
        <View style={stylesThemed.iconWrap}>
          <Feather name="arrow-down-left" size={19} color={UI.blue2} />
        </View>
        <Text style={stylesThemed.headline}>{message.headline}</Text>
        <Text style={stylesThemed.body}>{message.body}</Text>
        <Text style={stylesThemed.lastActive}>
          Last active: {lastActiveLabel || 'a while ago'}
        </Text>
        <Pressable style={stylesThemed.button} onPress={onPickSmall} disabled={isChoosing}>
          {isChoosing ? (
            <ActivityIndicator color="#08111F" />
          ) : (
            <Text style={stylesThemed.buttonText}>Pick something small</Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}
