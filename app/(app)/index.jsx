import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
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

import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import {
  completeTask,
  getActiveQueue,
  getSessionState,
  selectNextTask,
  skipTask,
} from '@/utils/taskManager';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderStrong: 'rgba(112, 160, 255, 0.36)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
};
const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

function parseDifficulty(difficulty) {
  const parsed = Number.parseInt(String(difficulty ?? 3), 10);
  if (Number.isNaN(parsed)) {
    return 3;
  }
  return Math.min(5, Math.max(1, parsed));
}

function isDueToday(dueDate) {
  if (!dueDate) {
    return false;
  }

  const due = new Date(dueDate);
  const today = new Date();
  return (
    due.getFullYear() === today.getFullYear() &&
    due.getMonth() === today.getMonth() &&
    due.getDate() === today.getDate()
  );
}

function getTaskMeta(task) {
  if (task?.estimated_minutes) {
    return `${task.estimated_minutes} min`;
  }

  if (Array.isArray(task?.micro_steps) && task.micro_steps.length > 0) {
    return `${task.micro_steps.length} steps`;
  }

  return task?.due_date ? 'Timed' : 'Open';
}

function getTaskCategory(task) {
  return "TODAY'S TASK";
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
  const { isDark } = useTheme();
  const { user, profile, signOut } = useAuth();

  const [queue, setQueue] = useState([]);
  const [sessionState, setSessionState] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAnimating, setIsAnimating] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [skippedTaskId, setSkippedTaskId] = useState(null);

  const cardTranslateX = useSharedValue(0);
  const cardOpacity = useSharedValue(1);

  const preferredTask = selectNextTask(queue, profile, sessionState);
  const alternateQueue = skippedTaskId
    ? queue.filter((task) => task.id !== skippedTaskId)
    : queue;
  const alternateTask = selectNextTask(alternateQueue, profile, sessionState);
  const currentTask = alternateTask ?? preferredTask;
  const waitingCount = Math.max(0, queue.length - (currentTask ? 1 : 0));
  const nextTask = currentTask ? queue.find((task) => task.id !== currentTask.id) : null;

  const loadQueue = useCallback(async () => {
    if (!user?.id) {
      setIsLoading(false);
      return;
    }

    setErrorMessage(null);
    setIsLoading(true);

    try {
      const [tasks, nextSessionState] = await Promise.all([
        getActiveQueue(user.id),
        getSessionState(user.id),
      ]);

      console.log('[home] fetched task count:', tasks.length);
      setQueue(tasks);
      setSessionState(nextSessionState);
      setSkippedTaskId((id) => (tasks.some((task) => task.id !== id) ? id : null));
    } catch (error) {
      console.log('[home] fetch error:', error?.message ?? error);
      if (__DEV__) {
        console.warn('[home] queue load failed:', error?.message ?? error);
      }
      setErrorMessage('Could not load your queue. Try again in a moment.');
    } finally {
      setIsLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useFocusEffect(
    useCallback(() => {
      console.log('Home focused, refetching tasks');
      void loadQueue();
    }, [loadQueue]),
  );

  const cardAnimatedStyle = useAnimatedStyle(() => ({
    opacity: cardOpacity.value,
    transform: [{ translateX: cardTranslateX.value }],
  }));

  const resetCardPosition = useCallback(() => {
    cardTranslateX.value = 0;
    cardOpacity.value = 1;
    setIsAnimating(false);
  }, [cardOpacity, cardTranslateX]);

  const finishTaskAction = useCallback(
    async (action) => {
      if (!currentTask || !user?.id) {
        resetCardPosition();
        return;
      }

      try {
        const result =
          action === 'complete'
            ? await completeTask(currentTask.id, user.id)
            : await skipTask(currentTask.id, user.id);

        if (typeof result?.momentum === 'number') {
          setSessionState((state) => ({
            ...(state ?? {}),
            momentum: result.momentum,
          }));
        }

        if (action === 'skip') {
          setSkippedTaskId(currentTask.id);
        } else {
          setSkippedTaskId(null);
        }

        await loadQueue();
      } catch (error) {
        if (__DEV__) {
          console.warn(`[home] ${action} failed:`, error?.message ?? error);
        }
        setErrorMessage('That did not save. Try again.');
      }

      resetCardPosition();
    },
    [currentTask, loadQueue, resetCardPosition, user?.id],
  );

  const animateCardOut = useCallback(
    (direction, action) => {
      if (isAnimating || !currentTask) return;
      setIsAnimating(true);
      const outX = direction === 'right' ? width * 0.85 : -width * 0.85;
      cardTranslateX.value = withTiming(outX, { duration: 280 });
      cardOpacity.value = withTiming(0, { duration: 260 }, (finished) => {
        if (finished) {
          runOnJS(finishTaskAction)(action);
        }
      });
    },
    [cardOpacity, cardTranslateX, currentTask, finishTaskAction, isAnimating, width],
  );

  useEffect(() => {
    cardTranslateX.value = 0;
    cardOpacity.value = 1;
  }, [currentTask?.id, cardOpacity, cardTranslateX]);

  async function onDevSignOut() {
    const result = await signOut();
    if (!result.ok) {
      console.log('[auth] dev sign out error:', result.message);
      return;
    }

    console.log('[auth] dev sign out successful');
    router.replace('/(onboarding)');
  }

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 10) + 6,
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 24,
        },
        wordmark: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '700',
          letterSpacing: 2.8,
          color: UI.text,
        },
        iconRow: {
          flexDirection: 'row',
          gap: 10,
        },
        iconButton: {
          width: 34,
          height: 34,
          borderRadius: 17,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.07)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        devSignOut: {
          height: 34,
          borderRadius: 17,
          paddingHorizontal: 11,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        devSignOutText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '500',
          color: UI.muted,
        },
        greetingBlock: {
          paddingHorizontal: 20,
          marginBottom: 18,
        },
        greeting: {
          fontFamily: TYPE.sans,
          fontSize: 25,
          lineHeight: 31,
          fontWeight: '400',
          color: UI.text,
          marginBottom: 6,
        },
        greetingSub: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 15,
          fontWeight: '400',
          color: 'rgba(244, 247, 255, 0.50)',
        },
        weeklyRow: {
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          marginHorizontal: 20,
          marginBottom: 16,
          height: 64,
          paddingHorizontal: 14,
          paddingTop: 12,
          paddingBottom: 10,
          borderRadius: 20,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        barWrap: {
          alignItems: 'center',
          gap: 6,
          flex: 1,
        },
        bar: {
          width: 5,
          borderRadius: 4,
          backgroundColor: 'rgba(255, 255, 255, 0.14)',
        },
        barActive: {
          backgroundColor: UI.blue,
          shadowColor: UI.blue,
          shadowOpacity: 0.9,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 0 },
        },
        barLabel: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          fontWeight: '400',
          color: UI.faint,
          letterSpacing: 0,
        },
        barLabelActive: {
          color: UI.blue2,
        },
        section: {
          paddingHorizontal: 20,
          marginBottom: 10,
        },
        momentumLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          letterSpacing: 1.2,
          color: UI.faint,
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
          height: 4,
          borderRadius: 2,
          backgroundColor: 'rgba(255, 255, 255, 0.10)',
          overflow: 'hidden',
        },
        momentumFill: {
          height: 4,
          borderRadius: 2,
          backgroundColor: UI.blue,
        },
        momentumValue: {
          fontFamily: TYPE.medium,
          fontSize: 14,
          fontWeight: '600',
          color: UI.blue2,
          minWidth: 32,
          textAlign: 'right',
        },
        contextLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          letterSpacing: 1.5,
          textTransform: 'uppercase',
          color: UI.faint,
          marginBottom: 16,
        },
        spacer: {
          height: 0,
        },
        lowerBlock: {
          paddingHorizontal: 20,
          paddingTop: 0,
        },
        card: {
          minHeight: 174,
          backgroundColor: UI.panel,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: UI.border,
          padding: 16,
          marginBottom: 18,
          overflow: 'hidden',
          shadowColor: '#000000',
          shadowOpacity: 0.45,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 16 },
        },
        categoryRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          marginBottom: 13,
        },
        categoryDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: UI.blue,
        },
        categoryText: {
          fontFamily: TYPE.sans,
          fontSize: 8,
          fontWeight: '500',
          letterSpacing: 0.7,
          color: 'rgba(244, 247, 255, 0.43)',
        },
        taskTitle: {
          fontFamily: TYPE.sans,
          fontSize: 24,
          lineHeight: 28,
          fontWeight: '400',
          color: UI.text,
          marginBottom: 10,
          maxWidth: '68%',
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
          backgroundColor: 'rgba(255, 255, 255, 0.07)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        chipText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '400',
          color: 'rgba(244, 247, 255, 0.52)',
        },
        chipUrgent: {
          backgroundColor: 'rgba(78, 139, 255, 0.13)',
          borderColor: UI.borderStrong,
        },
        chipUrgentText: {
          color: UI.blue2,
        },
        doneButton: {
          flex: 1,
          height: 44,
          borderRadius: 10,
          backgroundColor: UI.blue,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 0,
          shadowColor: UI.blue,
          shadowOpacity: 0.6,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        doneButtonInner: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
        },
        doneButtonText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          fontWeight: '500',
          color: '#FFFFFF',
        },
        actionRow: {
          flexDirection: 'row',
          gap: 12,
          marginTop: 14,
        },
        secondaryRow: {
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 8,
          marginBottom: 0,
          flex: 1,
        },
        secondaryButton: {
          width: '100%',
          paddingVertical: 8,
          minHeight: 44,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryText: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          fontWeight: '500',
          color: 'rgba(244, 247, 255, 0.72)',
          letterSpacing: 0,
        },
        separator: {
          display: 'none',
        },
        nextCard: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 66,
          borderRadius: 16,
          paddingHorizontal: 14,
          paddingVertical: 12,
          marginTop: 4,
          marginBottom: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        nextLabel: {
          fontFamily: TYPE.sans,
          fontSize: 8,
          fontWeight: '500',
          letterSpacing: 0.8,
          color: 'rgba(244, 247, 255, 0.42)',
          marginBottom: 5,
          textTransform: 'uppercase',
        },
        nextTitle: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 17,
          fontWeight: '400',
          color: UI.text,
        },
        nextMeta: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          fontWeight: '400',
          color: 'rgba(244, 247, 255, 0.45)',
          marginTop: 4,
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
          backgroundColor: 'rgba(255, 255, 255, 0.16)',
        },
        queueDotActive: {
          backgroundColor: UI.blue,
          width: 8,
          height: 8,
          borderRadius: 4,
        },
        queueLabel: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          fontWeight: '400',
          color: UI.faint,
          letterSpacing: 0,
        },
        emptyText: {
          fontFamily: TYPE.sans,
          fontSize: 23,
          lineHeight: 29,
          fontWeight: '400',
          color: UI.text,
        },
        emptySub: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '400',
          lineHeight: 15,
          color: 'rgba(244, 247, 255, 0.52)',
        },
        emptyActions: {
          gap: 10,
          marginTop: 24,
        },
        emptyPrimary: {
          height: 48,
          borderRadius: 24,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#EDF4FF',
        },
        emptyPrimaryText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: '#08111F',
        },
        emptySecondary: {
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        emptySecondaryText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: UI.text,
        },
        brainDumpButton: {
          position: 'absolute',
          right: 20,
          bottom: Math.max(insets.bottom, 10) + 86,
          width: 50,
          height: 50,
          borderRadius: 25,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(8, 12, 20, 0.94)',
          borderWidth: 1,
          borderColor: UI.borderStrong,
          shadowColor: UI.blue,
          shadowOpacity: 0.32,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 0 },
        },
        statusText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '400',
          lineHeight: 15,
          color: UI.muted,
          textAlign: 'center',
          marginBottom: 12,
        },
      }),
    [insets],
  );

  const taskDifficulty = parseDifficulty(currentTask?.difficulty);

  return (
    <View style={stylesThemed.root}>
      <Animated.View entering={FadeInUp.duration(400).delay(0)} style={stylesThemed.header}>
        <Text style={stylesThemed.wordmark}>DROME</Text>
        <View style={stylesThemed.iconRow}>
          {__DEV__ ? (
            <Pressable hitSlop={8} style={stylesThemed.devSignOut} onPress={onDevSignOut}>
              <Text style={stylesThemed.devSignOutText}>Dev Sign Out</Text>
            </Pressable>
          ) : null}
          <Pressable hitSlop={12} accessibilityLabel="Theme" style={stylesThemed.iconButton}>
            <Feather name={isDark ? 'sun' : 'moon'} size={16} color={UI.text} />
          </Pressable>
          <Pressable hitSlop={12} accessibilityLabel="Settings" style={stylesThemed.iconButton}>
            <Feather name="menu" size={17} color={UI.text} />
          </Pressable>
        </View>
      </Animated.View>

      <Animated.View entering={FadeInUp.duration(400).delay(40)} style={stylesThemed.greetingBlock}>
        <Text style={stylesThemed.greeting}>Good evening.</Text>
        <Text style={stylesThemed.greetingSub}>{"Let's get one important thing done."}</Text>
      </Animated.View>

      <View style={stylesThemed.spacer} />

      <Animated.View entering={FadeInUp.duration(400).delay(180)} style={stylesThemed.lowerBlock}>
        {isLoading ? (
          <View style={stylesThemed.card}>
            <ActivityIndicator color={UI.blue} />
          </View>
        ) : (
          <Animated.View style={[stylesThemed.card, currentTask && cardAnimatedStyle]}>
            {currentTask ? (
              <>
                <View style={stylesThemed.categoryRow}>
                  <View style={stylesThemed.categoryDot} />
                  <Text style={stylesThemed.categoryText}>
                    {getTaskCategory(currentTask)}
                  </Text>
                </View>
                <Text style={stylesThemed.taskTitle}>{currentTask.title}</Text>
                <View style={stylesThemed.metaRow}>
                  <View style={stylesThemed.chip}>
                    <Text style={stylesThemed.chipText}>{getTaskMeta(currentTask)}</Text>
                  </View>
                  {isDueToday(currentTask.due_date) && (
                    <View style={[stylesThemed.chip, stylesThemed.chipUrgent]}>
                      <Text style={[stylesThemed.chipText, stylesThemed.chipUrgentText]}>
                        Due today
                      </Text>
                    </View>
                  )}
                  <DifficultyDots
                    level={taskDifficulty}
                    color={UI.blue2}
                    muted="rgba(255, 255, 255, 0.14)"
                  />
                </View>
              </>
            ) : (
              <>
                <Text style={stylesThemed.emptyText}>
                  {"Nothing here yet. What's one thing on your mind right now?"}
                </Text>
                <Text style={stylesThemed.emptySub}>{"Add a task or brain dump when you're ready."}</Text>
                <View style={stylesThemed.emptyActions}>
                  <Pressable
                    style={stylesThemed.emptyPrimary}
                    onPress={() => router.push('/input')}>
                    <Text style={stylesThemed.emptyPrimaryText}>Add task</Text>
                  </Pressable>
                  <Pressable
                    style={stylesThemed.emptySecondary}
                    onPress={() => router.push('/(app)/brain-dump')}>
                    <Text style={stylesThemed.emptySecondaryText}>Brain dump</Text>
                  </Pressable>
                </View>
              </>
            )}

            <View style={[stylesThemed.actionRow, !currentTask && { opacity: 0.45 }]}>
              <Pressable
                style={({ pressed }) => [
                  stylesThemed.doneButton,
                  pressed && currentTask && { opacity: 0.88 },
                  !currentTask && { opacity: 0.4 },
                ]}
                onPress={() => animateCardOut('right', 'complete')}
                disabled={isAnimating || !currentTask}>
                <View style={stylesThemed.doneButtonInner}>
                  <Feather name="check" size={13} color="#FFFFFF" />
                  <Text style={stylesThemed.doneButtonText}>Done</Text>
                </View>
              </Pressable>

              <View style={stylesThemed.secondaryRow}>
                <Pressable
                  style={stylesThemed.secondaryButton}
                  onPress={() => animateCardOut('left', 'skip')}
                  disabled={isAnimating || !currentTask}>
                  <Text style={stylesThemed.secondaryText}>Skip</Text>
                </Pressable>
                <Pressable
                  style={[stylesThemed.secondaryButton, { minHeight: 36 }]}
                  onPress={() => {
                    if (!currentTask) {
                      return;
                    }

                    router.push({
                      pathname: '/(app)/breakdown',
                      params: {
                        id: currentTask.id,
                        title: currentTask.title,
                        category: currentTask.category,
                        difficulty: String(currentTask.difficulty),
                      },
                    });
                  }}
                  disabled={isAnimating || !currentTask}>
                  <Text style={stylesThemed.secondaryText}>Break it down</Text>
                </Pressable>
              </View>
            </View>
          </Animated.View>
        )}

        {errorMessage ? <Text style={stylesThemed.statusText}>{errorMessage}</Text> : null}

        {nextTask ? (
          <View style={stylesThemed.nextCard}>
            <View>
              <Text style={stylesThemed.nextLabel}>Up next</Text>
              <Text style={stylesThemed.nextTitle}>{nextTask.title}</Text>
              <Text style={stylesThemed.nextMeta}>{getTaskMeta(nextTask)}</Text>
            </View>
            <Feather name="arrow-right" size={16} color={UI.muted} />
          </View>
        ) : null}

        {queue.length > 0 ? (
          <View style={stylesThemed.queueRow}>
            {queue.map((task) => (
              <View
                key={task.id}
                style={[
                  stylesThemed.queueDot,
                  task.id === currentTask?.id && stylesThemed.queueDotActive,
                ]}
              />
            ))}
            {waitingCount > 0 && (
              <Text style={stylesThemed.queueLabel}>+{waitingCount} waiting</Text>
            )}
          </View>
        ) : null}
      </Animated.View>

      <Pressable
        accessibilityLabel="Brain dump"
        hitSlop={10}
        onPress={() => router.push('/(app)/brain-dump')}
        style={stylesThemed.brainDumpButton}>
        <MaterialCommunityIcons name="brain" size={24} color={UI.blue2} />
      </Pressable>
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
