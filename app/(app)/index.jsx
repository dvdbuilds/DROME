import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  FadeInUp,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const DEMO_TASKS = [
  {
    id: '1',
    category: 'WORK',
    title: 'Review quarterly roadmap draft',
    time: '25 min',
    dueToday: true,
    difficulty: 4,
  },
  {
    id: '2',
    category: 'HEALTH',
    title: "Prepare tomorrow's meals",
    time: '15 min',
    dueToday: false,
    difficulty: 2,
  },
  {
    id: '3',
    category: 'PERSONAL',
    title: 'Reply to landlord message',
    time: '10 min',
    dueToday: true,
    difficulty: 1,
  },
  {
    id: '4',
    category: 'CREATIVE',
    title: 'Sketch app onboarding flow',
    time: '40 min',
    dueToday: false,
    difficulty: 5,
  },
];

const WEEKLY_ACTIVITY = [0.35, 0.55, 0.8, 0.45, 0.65, 0.25, 0.5];
const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function getMondayIndex() {
  return (new Date().getDay() + 6) % 7;
}

function DifficultyDots({ level, color, muted }) {
  return (
    <View style={styles.dotsRow}>
      {Array.from({ length: 5 }).map((_, i) => (
        <View
          key={i}
          style={[
            styles.dot,
            { backgroundColor: i < level ? color : muted },
          ]}
        />
      ))}
    </View>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { colors, isDark } = useTheme();

  const [taskIndex, setTaskIndex] = useState(0);
  const [momentum, setMomentum] = useState(68);
  const [isAnimating, setIsAnimating] = useState(false);

  const cardTranslateX = useSharedValue(0);
  const cardOpacity = useSharedValue(1);

  const todayIndex = getMondayIndex();
  const queue = DEMO_TASKS;
  const currentTask = queue[taskIndex % queue.length];
  const waitingCount = Math.max(0, queue.length - taskIndex - 1);

  const cardAnimatedStyle = useAnimatedStyle(() => ({
    opacity: cardOpacity.value,
    transform: [{ translateX: cardTranslateX.value }],
  }));

  const resetCardPosition = useCallback(() => {
    cardTranslateX.value = 0;
    cardOpacity.value = 1;
    setIsAnimating(false);
  }, [cardOpacity, cardTranslateX]);

  const advanceTask = useCallback(
    (momentumDelta) => {
      setTaskIndex((i) => (i + 1) % queue.length);
      setMomentum((m) => Math.min(100, Math.max(0, m + momentumDelta)));
      resetCardPosition();
    },
    [queue.length, resetCardPosition],
  );

  const animateCardOut = useCallback(
    (direction, momentumDelta) => {
      if (isAnimating) return;
      setIsAnimating(true);
      const outX = direction === 'right' ? width * 0.85 : -width * 0.85;
      cardTranslateX.value = withTiming(outX, { duration: 280 });
      cardOpacity.value = withTiming(0, { duration: 260 }, (finished) => {
        if (finished) {
          runOnJS(advanceTask)(momentumDelta);
        }
      });
    },
    [advanceTask, cardOpacity, cardTranslateX, isAnimating, width],
  );

  useEffect(() => {
    cardTranslateX.value = 0;
    cardOpacity.value = 1;
  }, [taskIndex, cardOpacity, cardTranslateX]);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: colors.background,
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 12) + 8,
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 28,
        },
        wordmark: {
          fontFamily: fonts.displayExtra,
          fontSize: 22,
          letterSpacing: 3,
          color: colors.text,
        },
        iconRow: {
          flexDirection: 'row',
          gap: 16,
        },
        weeklyRow: {
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          paddingHorizontal: 20,
          marginBottom: 40,
          height: 56,
        },
        barWrap: {
          alignItems: 'center',
          gap: 6,
          flex: 1,
        },
        bar: {
          width: 8,
          borderRadius: 4,
          backgroundColor: colors.border,
        },
        barActive: {
          backgroundColor: colors.accent,
        },
        barLabel: {
          fontFamily: fonts.mono,
          fontSize: 9,
          color: colors.textMuted,
          letterSpacing: 0.5,
        },
        barLabelActive: {
          color: colors.accent,
        },
        section: {
          paddingHorizontal: 20,
        },
        momentumLabel: {
          fontFamily: fonts.mono,
          fontSize: 10,
          letterSpacing: 1.2,
          color: colors.textMuted,
          marginBottom: 8,
        },
        momentumRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          marginBottom: 8,
        },
        momentumTrack: {
          flex: 1,
          height: 3,
          borderRadius: 2,
          backgroundColor: colors.border,
          overflow: 'hidden',
        },
        momentumFill: {
          height: 3,
          borderRadius: 2,
          backgroundColor: colors.accent,
        },
        momentumValue: {
          fontFamily: fonts.monoMedium,
          fontSize: 14,
          color: colors.accent,
          minWidth: 32,
          textAlign: 'right',
        },
        contextLabel: {
          fontFamily: fonts.mono,
          fontSize: 10,
          letterSpacing: 1.5,
          textTransform: 'uppercase',
          color: colors.textMuted,
          marginBottom: 16,
        },
        spacer: {
          flex: 1,
          minHeight: 24,
        },
        lowerBlock: {
          paddingHorizontal: 20,
          paddingTop: 8,
        },
        card: {
          backgroundColor: colors.surface,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: colors.border,
          padding: 22,
          marginBottom: 28,
        },
        categoryRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          marginBottom: 12,
        },
        categoryDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: colors.accent,
        },
        categoryText: {
          fontFamily: fonts.mono,
          fontSize: 10,
          letterSpacing: 1.2,
          color: colors.textMuted,
        },
        taskTitle: {
          fontFamily: fonts.display,
          fontSize: 27,
          lineHeight: 34,
          color: colors.text,
          marginBottom: 20,
        },
        metaRow: {
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
        },
        chip: {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: isDark ? '#1E1E1E' : '#EEEEEE',
        },
        chipText: {
          fontFamily: fonts.mono,
          fontSize: 11,
          color: colors.textMuted,
        },
        chipUrgent: {
          backgroundColor: isDark ? 'rgba(231,76,60,0.15)' : 'rgba(192,57,43,0.1)',
        },
        chipUrgentText: {
          color: colors.urgent,
        },
        doneButton: {
          height: 64,
          borderRadius: 12,
          backgroundColor: colors.accent,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 22,
        },
        doneButtonText: {
          fontFamily: fonts.display,
          fontSize: 18,
          color: '#FFFFFF',
        },
        secondaryRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 36,
        },
        secondaryButton: {
          paddingVertical: 8,
          paddingHorizontal: 16,
        },
        secondaryText: {
          fontFamily: fonts.mono,
          fontSize: 12,
          color: colors.textMuted,
          letterSpacing: 0.3,
        },
        separator: {
          width: 1,
          height: 14,
          backgroundColor: colors.border,
          marginHorizontal: 4,
        },
        queueRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          marginBottom: 8,
        },
        queueDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: colors.border,
        },
        queueDotActive: {
          backgroundColor: colors.accent,
          width: 8,
          height: 8,
          borderRadius: 4,
        },
        queueLabel: {
          fontFamily: fonts.mono,
          fontSize: 10,
          color: colors.textMuted,
          letterSpacing: 0.5,
        },
      }),
    [colors, insets, isDark],
  );

  return (
    <View style={stylesThemed.root}>
      <Animated.View entering={FadeInUp.duration(400).delay(0)} style={stylesThemed.header}>
        <Text style={stylesThemed.wordmark}>DROME</Text>
        <View style={stylesThemed.iconRow}>
          <Pressable hitSlop={12} accessibilityLabel="Theme">
            <Feather name={isDark ? 'sun' : 'moon'} size={20} color={colors.textMuted} />
          </Pressable>
          <Pressable hitSlop={12} accessibilityLabel="Settings">
            <Feather name="settings" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
      </Animated.View>

      <Animated.View entering={FadeInUp.duration(400).delay(60)} style={stylesThemed.weeklyRow}>
        {WEEKLY_ACTIVITY.map((level, i) => {
          const isToday = i === todayIndex;
          return (
            <View key={i} style={stylesThemed.barWrap}>
              <View
                style={[
                  stylesThemed.bar,
                  { height: 8 + level * 32 },
                  isToday && stylesThemed.barActive,
                ]}
              />
              <Text style={[stylesThemed.barLabel, isToday && stylesThemed.barLabelActive]}>
                {DAY_LABELS[i]}
              </Text>
            </View>
          );
        })}
      </Animated.View>

      <Animated.View entering={FadeInUp.duration(400).delay(120)} style={stylesThemed.section}>
        <Text style={stylesThemed.momentumLabel}>MOMENTUM</Text>
        <View style={stylesThemed.momentumRow}>
          <View style={stylesThemed.momentumTrack}>
            <View style={[stylesThemed.momentumFill, { width: `${momentum}%` }]} />
          </View>
          <Text style={stylesThemed.momentumValue}>{momentum}</Text>
        </View>
      </Animated.View>

      <View style={stylesThemed.spacer} />

      <Animated.View entering={FadeInUp.duration(400).delay(180)} style={stylesThemed.lowerBlock}>
        <Text style={stylesThemed.contextLabel}>Right now</Text>

        <Animated.View style={[stylesThemed.card, cardAnimatedStyle]}>
          <View style={stylesThemed.categoryRow}>
            <View style={stylesThemed.categoryDot} />
            <Text style={stylesThemed.categoryText}>{currentTask.category}</Text>
          </View>
          <Text style={stylesThemed.taskTitle}>{currentTask.title}</Text>
          <View style={stylesThemed.metaRow}>
            <View style={stylesThemed.chip}>
              <Text style={stylesThemed.chipText}>{currentTask.time}</Text>
            </View>
            {currentTask.dueToday && (
              <View style={[stylesThemed.chip, stylesThemed.chipUrgent]}>
                <Text style={[stylesThemed.chipText, stylesThemed.chipUrgentText]}>Due today</Text>
              </View>
            )}
            <DifficultyDots
              level={currentTask.difficulty}
              color={colors.accent}
              muted={colors.border}
            />
          </View>
        </Animated.View>

        <Pressable
          style={({ pressed }) => [
            stylesThemed.doneButton,
            pressed && { opacity: 0.88 },
          ]}
          onPress={() => animateCardOut('right', 6)}
          disabled={isAnimating}>
          <Text style={stylesThemed.doneButtonText}>Done</Text>
        </Pressable>

        <View style={stylesThemed.secondaryRow}>
          <Pressable
            style={stylesThemed.secondaryButton}
            onPress={() => animateCardOut('left', -2)}
            disabled={isAnimating}>
            <Text style={stylesThemed.secondaryText}>Skip</Text>
          </Pressable>
          <View style={stylesThemed.separator} />
          <Pressable
            style={stylesThemed.secondaryButton}
            onPress={() =>
              router.push({
                pathname: '/(app)/breakdown',
                params: {
                  id: currentTask.id,
                  title: currentTask.title,
                  category: currentTask.category,
                  difficulty: String(currentTask.difficulty),
                },
              })
            }
            disabled={isAnimating}>
            <Text style={stylesThemed.secondaryText}>Break it down</Text>
          </Pressable>
        </View>

        <View style={stylesThemed.queueRow}>
          {queue.map((_, i) => (
            <View
              key={i}
              style={[
                stylesThemed.queueDot,
                i === taskIndex % queue.length && stylesThemed.queueDotActive,
              ]}
            />
          ))}
          {waitingCount > 0 && (
            <Text style={stylesThemed.queueLabel}>+{waitingCount} waiting</Text>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  dotsRow: {
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
