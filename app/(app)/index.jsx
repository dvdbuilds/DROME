import { Feather } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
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
import { getSmartNextTask } from '@/ai/selection';
import {
  BREAKDOWN_PROMPT_VERSION,
  BREAKDOWN_VARIANTS,
  normalizeTitle,
  recordBreakdownFeedback,
} from '@/ai/breakdown';
import { useAuth } from '@/utils/AuthContext';
import { formatDisplayDate, formatDisplayTime } from '@/utils/dateTime';
import { suggestFollowUpTask, shouldShowFollowUpSuggestion } from '@/utils/followUpSuggestions';
import { createTaskFromDraft } from '@/utils/taskStore';
import {
  trackBreakdownAbandoned,
  trackBreakdownCompleted,
  trackBreakdownTriggered,
  trackEvent,
  trackHomeOpened,
  trackQueueOpened,
  trackRhythmCompleted,
  trackRhythmSkipped,
  trackSessionStarted,
  trackSmartSelectionShown,
  trackTaskCompleted,
  trackTaskSkipped,
} from '@/utils/analytics';
import { getBreakdownSteps } from '@/utils/breakdown';
import { getFriendlyErrorMessage } from '@/utils/errorMessages';
import { trackBehavioralEvent } from '@/utils/behavioralEvents';
import {
  applyMomentumEvent,
  getExecutionMomentumBucket,
  getMomentumLabel,
  getMomentumState,
  normalizeDifficultyLevel,
  scoreTaskForExecution,
} from '@/utils/executionEngine';
import { selectCurrentExecutionAction } from '@/utils/currentActionSelector';
import { getBehavioralProfile, refreshBehavioralProfileIfStale } from '@/utils/behavioralProfile';
import {
  completeTask,
  getExecutionQueue,
  getSessionState,
  getTaskDurationSignal,
  skipTask,
} from '@/utils/taskManager';
import { restoreRecentWorkPeriods, trackWorkActivity } from '@/utils/workPeriods';
import { getRhythms } from '@/utils/rhythmManager';
import {
  getDueRhythmExecutionItems,
  markRhythmCompletedFromExecution,
} from '@/utils/rhythmDue';
import { stableItemKey } from '@/utils/dedupe';
import { refreshWidgetSnapshotForUser } from '@/utils/widgetSnapshot';
import { getLastWidgetHeadlessResult } from '@/utils/widgetHeadlessTask';
import FloatingActionMenu from '@/components/FloatingActionMenu';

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

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning.';
  if (hour < 17) return 'Good afternoon.';
  if (hour < 21) return 'Good evening.';
  return 'Good night.';
}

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

function formatTimeLabel(time) {
  return formatDisplayTime(time);
}

function getTimingLabel(task) {
  if (task?.due_time) return formatTimeLabel(task.due_time);
  if (task?.preferred_time && task.preferred_time !== 'anytime') {
    return task.preferred_time.charAt(0).toUpperCase() + task.preferred_time.slice(1);
  }
  return null;
}

function getTaskMeta(task) {
  if ((task?.type === 'rhythm_instance' || task?.type === 'rhythm') && Number(task?.streak) > 0) {
    return 'Rhythm ready';
  }

  if (task?.estimated_minutes) {
    return `${task.estimated_minutes} min`;
  }

  if (Array.isArray(task?.micro_steps) && task.micro_steps.length > 0) {
    return `${task.micro_steps.length} steps`;
  }

  if (task?.due_date) {
    return formatDisplayDate(task.due_date) ?? 'Scheduled';
  }

  return getTimingLabel(task) ?? 'Open';
}

function getTaskTitle(task) {
  const title = String(task?.title ?? '').trim();
  return title || 'Untitled task';
}

function hashText(value) {
  const input = String(value ?? '');
  let hash = 0;
  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}

function sameTaskIdentity(a, b) {
  if (!a || !b) return false;
  const ids = new Set([a.id, a.local_id, a.remote_id, a.task_id, a.rhythm_id].filter(Boolean).map(String));
  return [b.id, b.local_id, b.remote_id, b.task_id, b.rhythm_id]
    .filter(Boolean)
    .some((id) => ids.has(String(id)));
}

function getTaskCategory(task) {
  if (task?.type === 'rhythm_instance' || task?.type === 'rhythm') {
    return 'Due rhythm';
  }

  return 'Next best action';
}

function isRhythmExecutionItem(item) {
  return item?.type === 'rhythm' || item?.type === 'rhythm_instance' || item?.source === 'rhythm';
}

function getMomentumSupportText(momentum) {
  if (momentum <= 29) return 'Start small. One clear move is enough.';
  if (momentum <= 59) return 'You have a steady window. Keep it simple.';
  return 'You are locked in. Stay with the next action.';
}

function getSelectionSupportText(item, durationSignal) {
  if (!item) return null;
  if (isRhythmExecutionItem(item)) {
    const urgency = String(item.rhythm_urgency ?? '').toLowerCase();
    if (urgency === 'critical' || urgency === 'high') {
      return 'This rhythm is ready for your window.';
    }
    return 'A due rhythm is a good next move.';
  }
  return durationSignal?.reason || 'DROME picked this because it fits the moment.';
}

function getPrimaryActionLabel(item) {
  return isRhythmExecutionItem(item) ? 'Complete rhythm' : 'Mark done';
}

function getQueuePreviewTitle(count) {
  if (count <= 1) return 'Only this for now';
  return 'Other possible moves';
}

function dedupeExecutionItems(items = []) {
  const unique = [];
  for (const item of items) {
    if (!item) continue;
    if (!unique.some((existing) => sameTaskIdentity(existing, item))) {
      unique.push(item);
    }
  }
  return unique;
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
  const { focusTaskId } = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { isDark } = useTheme();
  const { user, profile, signOut } = useAuth();

  const [queue, setQueue] = useState([]);
  const [sessionState, setSessionState] = useState(null);
  const [executionMomentumState, setExecutionMomentumState] = useState(null);
  const [behavioralProfile, setBehavioralProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAnimating, setIsAnimating] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [skippedTaskId, setSkippedTaskId] = useState(null);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [breakdownTaskId, setBreakdownTaskId] = useState(null);
  const [breakdownSteps, setBreakdownSteps] = useState([]);
  const [breakdownMeta, setBreakdownMeta] = useState(null);
  const [shownBreakdownVariantIds, setShownBreakdownVariantIds] = useState([]);
  const [minimizedBreakdownTaskIds, setMinimizedBreakdownTaskIds] = useState([]);
  const [isBreakdownLoading, setIsBreakdownLoading] = useState(false);
  const [breakdownMessage, setBreakdownMessage] = useState(null);
  const [smartSelection, setSmartSelection] = useState(null);
  const [followUpSuggestion, setFollowUpSuggestion] = useState(null);
  const [homeMenuOpen, setHomeMenuOpen] = useState(false);
  const deferTimers = useRef(new Map());
  const appStateRef = useRef(AppState.currentState);
  const sessionTrackedRef = useRef(false);
  const completedBreakdownTrackedRef = useRef(false);
  const breakdownTaskSignatureRef = useRef(null);
  const selectedTaskTrackedRef = useRef(null);
  const surfacedRhythmTrackedRef = useRef(new Set());
  const loadQueueRef = useRef(null);
  const processedHeadlessResultRef = useRef(null);

  const cardTranslateX = useSharedValue(0);
  const cardOpacity = useSharedValue(1);

  const executionContext = useMemo(
    () => ({
      now: new Date(),
      momentumState: executionMomentumState ?? {
        momentum: sessionState?.momentum ?? 20,
        currentFloorLevel: sessionState?.difficultyLevel ?? 1,
        consecutiveSkips: sessionState?.consecutiveSkips ?? 0,
      },
      preferredWorkTime: profile?.preferred_work_time ?? null,
      behavioralProfile: behavioralProfile ?? sessionState?.profile ?? profile,
    }),
    [behavioralProfile, executionMomentumState, profile, sessionState],
  );
  const currentActionSelection = useMemo(
    () =>
      selectCurrentExecutionAction({
        queue,
        executionContext,
        profile,
        sessionState,
        smartSelection,
        focusTaskId,
        skippedTaskId,
        source: 'home',
      }),
    [executionContext, focusTaskId, profile, queue, sessionState, skippedTaskId, smartSelection],
  );
  const currentTask = currentActionSelection.currentTask;
  const currentTaskId = currentTask?.id ?? null;
  const currentTaskTitle = currentTask?.title ?? '';
  const currentTaskSkipCount = currentTask?.skip_count ?? 0;
  const waitingCount = Math.max(0, queue.length - (currentTask ? 1 : 0));
  const activeTasks = queue;
  const previewTasks = currentTask
    ? activeTasks.filter((task) => task.id !== currentTask.id).slice(0, 3)
    : activeTasks.slice(0, 3);
  const remainingCount = Math.max(
    activeTasks.length - (currentTask ? 1 : 0) - previewTasks.length,
    0,
  );
  const isBreakdownOpen = Boolean(currentTaskId && breakdownTaskId === currentTaskId);
  const isBreakdownMinimized = Boolean(currentTaskId && minimizedBreakdownTaskIds.includes(currentTaskId));
  const completedBreakdownSteps = breakdownSteps.filter((step) => step.completed).length;
  const allBreakdownStepsComplete =
    isBreakdownOpen && breakdownSteps.length > 0 && completedBreakdownSteps === breakdownSteps.length;
  const durationSignal = currentTask
    ? getTaskDurationSignal(currentTask, profile, sessionState)
    : null;
  const momentumValue = executionMomentumState?.momentum ?? sessionState?.momentum ?? 20;
  const momentumLabel = getMomentumLabel(momentumValue);
  const momentumSupportText = getMomentumSupportText(momentumValue);
  const selectionSupportText = getSelectionSupportText(currentTask, durationSignal);
  const selectedTaskScore = currentTask
    ? Math.round(scoreTaskForExecution(currentTask, executionContext).score)
    : null;

  useEffect(() => {
    if (!user?.id) return;
    void restoreRecentWorkPeriods(user.id);
    void trackWorkActivity('app_opened', { userId: user.id });
    void getBehavioralProfile(user.id).then((nextProfile) => {
      if (nextProfile) setBehavioralProfile(nextProfile);
    });
    void refreshBehavioralProfileIfStale(user.id).then((result) => {
      if (result?.profile) setBehavioralProfile(result.profile);
    });
  }, [user?.id]);

  useEffect(() => {
    if (!currentTask?.id) {
      return;
    }
    const signature = `${currentTask.id}:${momentumValue}:${executionMomentumState?.currentFloorLevel ?? 'floor'}`;
    if (selectedTaskTrackedRef.current === signature) {
      return;
    }
    selectedTaskTrackedRef.current = signature;
    trackEvent('execution_task_selected', {
      difficulty_level: normalizeDifficultyLevel(currentTask),
      momentum_bucket: getExecutionMomentumBucket(momentumValue),
      source: currentTask.source ?? currentTask.type ?? 'task',
      category: currentTask.category ?? null,
      has_due_date: Boolean(currentTask.due_date),
      preferred_time: currentTask.preferred_time ?? null,
    });
  }, [currentTask, executionMomentumState?.currentFloorLevel, momentumValue]);

  useEffect(() => {
    let cancelled = false;

    async function writeWidgetSnapshot() {
      if (!user?.id) return;
      if (cancelled) return;
      await refreshWidgetSnapshotForUser(user.id, {
        currentTask,
        queue,
        remainingToday: queue.length,
        source: 'home_current_task',
      });
    }

    void writeWidgetSnapshot().catch((error) => {
      if (__DEV__) {
        console.warn('[widget-snapshot] write skipped:', error?.message ?? error);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [currentTask, queue, user?.id]);

  const checkHeadlessCompletionAndRefresh = useCallback(async (source = 'unknown') => {
    if (!user?.id) return false;

    try {
      const result = await getLastWidgetHeadlessResult();
      const resultKey = result?.finishedAt ?? result?.startedAt ?? null;
      const shouldRefresh = Boolean(result?.completeOk && resultKey && processedHeadlessResultRef.current !== resultKey);
      if (__DEV__) {
        console.log('[home] headless completion check', {
          source,
          detectedHeadlessCompletion: shouldRefresh,
          completeOk: Boolean(result?.completeOk),
        });
      }

      if (!shouldRefresh) {
        return false;
      }

      processedHeadlessResultRef.current = resultKey;
      setSkippedTaskId(null);
      setSmartSelection(null);
      setBreakdownTaskId(null);
      await loadQueueRef.current?.();
      return true;
    } catch (error) {
      if (__DEV__) {
        console.warn('[home] headless completion check skipped:', error?.message ?? error);
      }
      return false;
    }
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return undefined;
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasInactive = appStateRef.current !== 'active';
      appStateRef.current = nextState;
      if (nextState === 'active' && wasInactive) {
        if (__DEV__) {
          console.log('[home] app active refresh started');
        }
        void trackWorkActivity('app_opened', { userId: user.id });
        void checkHeadlessCompletionAndRefresh('app_active');
        void loadQueueRef.current?.();
        void refreshWidgetSnapshotForUser(user.id, { source: 'home_app_active' });
      } else if (nextState !== 'active') {
        void refreshWidgetSnapshotForUser(user.id, { source: 'home_app_background' });
      }
    });
    return () => subscription.remove();
  }, [checkHeadlessCompletionAndRefresh, user?.id]);

  const mergeDueRhythmItems = useCallback(async (items = []) => {
    if (!user?.id) return items;

    try {
      const rhythms = await getRhythms(user.id);
      const rhythmItems = getDueRhythmExecutionItems(rhythms, new Date());
      rhythmItems.forEach((item) => {
        if (surfacedRhythmTrackedRef.current.has(item.id)) return;
        surfacedRhythmTrackedRef.current.add(item.id);
        trackEvent('rhythm_surfaced_in_execution', {
          urgency: item.rhythm_urgency ?? null,
          preferred_time: item.preferred_time ?? null,
          difficulty_level: normalizeDifficultyLevel(item),
        });
      });
      return dedupeExecutionItems([...items, ...rhythmItems]);
    } catch (error) {
      if (__DEV__) {
        console.warn('[home] due rhythm load skipped:', error?.message ?? error);
      }
      return items;
    }
  }, [user?.id]);

  const loadQueue = useCallback(async () => {
    if (!user?.id) {
      setIsLoading(false);
      return;
    }

    setErrorMessage(null);

    try {
      const localTasks = await getExecutionQueue(user.id, { localOnly: true });
      if (localTasks.length > 0) {
        setQueue(await mergeDueRhythmItems(localTasks));
        setIsLoading(false);
      } else {
        setIsLoading(true);
      }

      const [tasks, nextSessionState] = await Promise.all([
        getExecutionQueue(user.id),
        getSessionState(user.id),
      ]);
      const nextMomentumState = await getMomentumState();

      const executableItems = await mergeDueRhythmItems(tasks);
      if (__DEV__) {
        const selectedItem = executableItems[0] ?? null;
        console.log('[home] queue loaded', {
          fetchedTaskCount: tasks.length,
          executableItemCount: executableItems.length,
          selectedItemType: selectedItem?.type ?? selectedItem?.source ?? 'task',
          selectedHasDueDate: Boolean(selectedItem?.due_date),
          selectedPreferredTime: selectedItem?.preferred_time ?? null,
        });
      }
      setQueue(executableItems);
      const effectiveSessionState = {
        ...nextSessionState,
        momentum: nextMomentumState.momentum,
        consecutiveSkips: nextMomentumState.consecutiveSkips,
        difficultyLevel: nextMomentumState.currentFloorLevel,
      };
      setSessionState(effectiveSessionState);
      setExecutionMomentumState(nextMomentumState);
      trackHomeOpened(user.id, {
        has_active_item: executableItems.length > 0,
        active_item_type: executableItems[0]?.type ?? null,
        queue_count: executableItems.length,
      });
      if (!sessionTrackedRef.current) {
        trackSessionStarted(user.id, focusTaskId ? 'notification' : 'fresh', {
          tasks_in_queue: executableItems.length,
        });
        sessionTrackedRef.current = true;
      }
      setSkippedTaskId((id) => (executableItems.some((task) => task.id === id) ? id : null));
      setSmartSelection((selection) => {
        const stillActive = selection?.taskId
          ? executableItems.some((task) => task.id === selection.taskId)
          : false;
        if (__DEV__ && selection?.taskId && !stillActive) {
          console.log('[home] stale smart selection cleared', {
            staleSmartSelectionCleared: true,
          });
        }
        return stillActive ? selection : null;
      });
      return { tasks: executableItems, session: effectiveSessionState };
    } catch (error) {
      console.warn('[home] queue load failed:', error?.message ?? error);
      setErrorMessage('Could not load your queue. Try again in a moment.');
      return { tasks: [], session: null };
    } finally {
      setIsLoading(false);
    }
  }, [focusTaskId, mergeDueRhythmItems, user?.id]);

  useEffect(() => {
    loadQueueRef.current = loadQueue;
    return () => {
      if (loadQueueRef.current === loadQueue) {
        loadQueueRef.current = null;
      }
    };
  }, [loadQueue]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(
    () => () => {
      deferTimers.current.forEach((timer) => clearTimeout(timer));
      deferTimers.current.clear();
    },
    [],
  );

  useFocusEffect(
    useCallback(() => {
      if (__DEV__) {
        console.log('[home] focus refresh started');
      }
      void checkHeadlessCompletionAndRefresh('focus');
      void loadQueue();
    }, [checkHeadlessCompletionAndRefresh, loadQueue]),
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

  const getFreshTask = useCallback(
    async (task) => {
      if (!task || !user?.id) {
        return task;
      }

      try {
        const freshQueue = await getExecutionQueue(user.id, {
          localOnly: true,
          includeFutureRhythms: true,
          session: sessionState,
        });
        return freshQueue.find((item) => sameTaskIdentity(item, task)) ?? task;
      } catch (error) {
        if (__DEV__) {
          console.warn('[breakdown] fresh task lookup failed:', error?.message ?? error);
        }
        return task;
      }
    },
    [sessionState, user?.id],
  );

  const openBreakdown = useCallback(
    async (message = null, taskOverride = null, options = {}) => {
      const initialTask = taskOverride ?? currentTask;
      const targetTask = await getFreshTask(initialTask);

      if (!targetTask) {
        return;
      }

      void trackWorkActivity(
        options.variantType ? 'breakdown_variant_requested' : 'breakdown_opened',
        {
          userId: user?.id,
          momentum: sessionState?.momentum,
        },
      );

      const normalizedTitleHash = hashText(normalizeTitle(targetTask.title));
      const taskSignature = {
        taskId: targetTask.id,
        titleHash: normalizedTitleHash,
        updatedAt: targetTask.updated_at ?? targetTask.created_at ?? null,
      };
      const staleBreakdown =
        breakdownTaskSignatureRef.current?.taskId === targetTask.id &&
        breakdownTaskSignatureRef.current?.titleHash !== normalizedTitleHash;
      const effectiveBreakdownMeta = staleBreakdown ? null : breakdownMeta;
      const effectiveShownVariantIds = staleBreakdown ? [] : shownBreakdownVariantIds;
      const effectivePreviousSteps = staleBreakdown
        ? []
        : breakdownSteps.map((step) => step.text).filter(Boolean);

      if (__DEV__) {
        if (__DEV__) console.log('[breakdown] user opened');
        if (__DEV__) console.log('[breakdown] requested for task id', targetTask.id);
        if (__DEV__) console.log('[breakdown] requested task updated_at', taskSignature.updatedAt);
        if (__DEV__) console.log('[breakdown] requested normalized title hash', normalizedTitleHash);
        if (__DEV__) console.log('[breakdown] cache key', {
          prompt_version: BREAKDOWN_PROMPT_VERSION,
          variant_type: options.variantType ?? BREAKDOWN_VARIANTS.default,
          title_hash: normalizedTitleHash,
        });
        if (__DEV__) console.log('[task-edit] cleared stale breakdown true/false', staleBreakdown);
      }

      if (staleBreakdown) {
        setBreakdownSteps([]);
        setBreakdownMeta(null);
        setShownBreakdownVariantIds([]);
      }

      setMinimizedBreakdownTaskIds((ids) => ids.filter((id) => id !== targetTask.id));
      setBreakdownTaskId(targetTask.id);
      const loadingMessage =
        options.variantType === BREAKDOWN_VARIANTS.alternate
          ? 'Trying another way...'
          : options.variantType === BREAKDOWN_VARIANTS.smaller
            ? 'Breaking it down further...'
            : message;
      setBreakdownMessage(loadingMessage);
      setIsBreakdownLoading(true);
      completedBreakdownTrackedRef.current = false;
      if (!options.variantType || options.variantType === BREAKDOWN_VARIANTS.default) {
        setShownBreakdownVariantIds([]);
      }
      trackBreakdownTriggered(user?.id, targetTask, {
        trigger_reason: 'manual',
        momentum_at_trigger: sessionState?.momentum,
        was_auto_triggered: false,
        source: 'unknown',
      });
      void trackBehavioralEvent('task_broken_down', {
        userId: user?.id,
        task_id: targetTask.id,
        task_category: targetTask.category,
        difficulty_level: targetTask.difficulty,
        momentum_at_event: sessionState?.momentum,
        source: options.variantType ? 'variant' : 'manual',
        metadata: {
          variant_type: options.variantType ?? BREAKDOWN_VARIANTS.default,
          was_auto_triggered: false,
        },
      });

      try {
        if (options.feedbackType && effectiveBreakdownMeta) {
          void recordBreakdownFeedback(effectiveBreakdownMeta, options.feedbackType);
        }

        const steps = await getBreakdownSteps(targetTask, profile, {
          variantType: options.variantType ?? BREAKDOWN_VARIANTS.default,
          previousSteps: effectivePreviousSteps,
          currentVariantId: effectiveBreakdownMeta?.id ?? null,
          excludeVariantIds: effectiveShownVariantIds,
          forceRegenerate: Boolean(options.forceRegenerate),
        });
        if (steps?.fallbackMessage) {
          setBreakdownMessage(steps.fallbackMessage);
        } else if (options.variantType) {
          setBreakdownMessage(null);
        }
        const nextMeta = steps?.breakdownMeta ?? null;
        setBreakdownMeta(nextMeta);
        if (nextMeta?.id) {
          setShownBreakdownVariantIds((ids) =>
            ids.includes(nextMeta.id) ? ids : [...ids, nextMeta.id],
          );
        }
        setBreakdownSteps(
          steps.slice(0, 5).map((step, index) => ({
            id: `${targetTask.id}-${index}`,
            text: String(step),
            completed: false,
          })),
        );
        breakdownTaskSignatureRef.current = taskSignature;
      } catch (error) {
        if (__DEV__) {
          console.warn('[home] breakdown failed:', error?.message ?? error);
        }
        setErrorMessage(options.variantType ? "I couldn't generate another version right now." : getFriendlyErrorMessage('ai_unavailable'));
      } finally {
        setIsBreakdownLoading(false);
      }
    },
    [
      breakdownMeta,
      breakdownSteps,
      currentTask,
      getFreshTask,
      profile,
      sessionState?.momentum,
      shownBreakdownVariantIds,
      user?.id,
    ],
  );

  const closeBreakdown = useCallback((options = {}) => {
    if (options.trackAbandon !== false && user?.id && breakdownTaskId && breakdownSteps.length > 0) {
      const completed = breakdownSteps.filter((step) => step.completed).length;
      if (completed > 0 && completed < breakdownSteps.length) {
        trackBreakdownAbandoned(user.id, completed, breakdownSteps.length);
      }
    }
    if (options.minimized && breakdownTaskId) {
      if (__DEV__) console.log('[breakdown] user minimized');
      setMinimizedBreakdownTaskIds((ids) => (ids.includes(breakdownTaskId) ? ids : [...ids, breakdownTaskId]));
    }
    setBreakdownTaskId(null);
    setBreakdownSteps([]);
    setBreakdownMeta(null);
    setShownBreakdownVariantIds([]);
    setBreakdownMessage(null);
    setIsBreakdownLoading(false);
  }, [breakdownSteps, breakdownTaskId, user?.id]);

  const toggleBreakdownStep = useCallback((stepId) => {
    const existingStep = breakdownSteps.find((step) => step.id === stepId);
    if (existingStep && !existingStep.completed && currentTask) {
      void trackBehavioralEvent('micro_step_completed', {
        userId: user?.id,
        task_id: currentTask.id,
        task_category: currentTask.category,
        difficulty_level: currentTask.difficulty,
        momentum_at_event: sessionState?.momentum,
        source: 'breakdown',
      });
      void applyMomentumEvent('micro_step_completed', currentTask)
        .then((state) => {
          setExecutionMomentumState(state);
          setSessionState((previous) => ({ ...(previous ?? {}), momentum: state.momentum }));
        })
        .catch((error) => {
          if (__DEV__) {
            console.warn('[execution-engine] micro-step momentum skipped:', error?.message ?? error);
          }
        });
    }
    setBreakdownSteps((steps) =>
      steps.map((step) =>
        step.id === stepId ? { ...step, completed: !step.completed } : step,
      ),
    );
  }, [breakdownSteps, currentTask, sessionState?.momentum, user?.id]);

  const finishTaskAction = useCallback(
    async (action) => {
      if (!currentTask || !user?.id) {
        resetCardPosition();
        return;
      }

      try {
        const isRhythmItem = isRhythmExecutionItem(currentTask);
        const result =
          action === 'complete'
            ? isRhythmItem
              ? await markRhythmCompletedFromExecution(currentTask.id)
              : await completeTask(currentTask.id, user.id)
            : isRhythmItem
              ? {
                  ok: true,
                  deferredUntil: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
                  message: 'Later for now.',
              }
              : await skipTask(currentTask.id, user.id);

        void refreshWidgetSnapshotForUser(user.id, { source: `home_${action}` });

        if (action === 'complete' && result?.alreadyCompleted) {
          setSkippedTaskId(null);
          setSmartSelection(null);
          closeBreakdown({ trackAbandon: false });
          await loadQueue();
          resetCardPosition();
          return;
        }

        if (typeof result?.momentum === 'number') {
          setSessionState((state) => ({
            ...(state ?? {}),
            momentum: result.momentum,
          }));
        }

        try {
          if (!(isRhythmItem && action === 'skip')) {
            const nextMomentumState = await applyMomentumEvent(
              action === 'complete' ? 'task_completed' : 'task_skipped',
              currentTask,
            );
            setExecutionMomentumState(nextMomentumState);
            setSessionState((state) => ({
              ...(state ?? {}),
              momentum: nextMomentumState.momentum,
              consecutiveSkips: nextMomentumState.consecutiveSkips,
              difficultyLevel: nextMomentumState.currentFloorLevel,
            }));
          }
        } catch (momentumError) {
          if (__DEV__) {
            console.warn('[execution-engine] momentum update skipped:', momentumError?.message ?? momentumError);
          }
        }

        if (action === 'complete') {
          void trackWorkActivity(
            isRhythmItem ? 'rhythm_completed' : 'task_completed',
            {
              userId: user.id,
              momentum: result?.momentum,
            },
          );
          if (isBreakdownOpen && breakdownMeta) {
            void recordBreakdownFeedback(breakdownMeta, 'completed_after_shown');
          }
          if (isRhythmItem) {
            trackRhythmCompleted(user.id, currentTask, {
              timing_state: result?.timingState ?? currentTask.timing_state,
              was_due: (result?.timingState ?? currentTask.timing_state) === 'due',
              was_overdue: (result?.timingState ?? currentTask.timing_state) === 'overdue',
            });
            setFollowUpSuggestion(null);
          } else {
            trackTaskCompleted(user.id, currentTask, {
              momentum: result?.momentum,
              was_broken_down: isBreakdownOpen,
            });
            const suggestion = suggestFollowUpTask(currentTask, { category: currentTask.category });
            if (shouldShowFollowUpSuggestion(suggestion)) {
              setFollowUpSuggestion(suggestion);
              trackEvent('smart_follow_up_shown', {
                source_task_category: currentTask.category ?? 'generic',
                confidence_bucket: suggestion.confidence_bucket,
              });
            } else {
              setFollowUpSuggestion(null);
            }
          }
        } else {
          void trackWorkActivity(isRhythmItem ? 'rhythm_deferred' : 'task_skipped', {
            userId: user.id,
            momentum: result?.momentum,
          });
          if (isBreakdownOpen && breakdownMeta) {
            void recordBreakdownFeedback(breakdownMeta, 'skipped_after_shown');
          }
          if (isRhythmItem) {
            trackRhythmSkipped(user.id, currentTask, {
              timing_state: result?.timingState ?? currentTask.timing_state,
            });
            void trackBehavioralEvent('rhythm_skipped', {
              userId: user.id,
              rhythm_id: currentTask.rhythm_id,
              task_category: currentTask.category,
              difficulty_level: normalizeDifficultyLevel(currentTask),
              source: 'execution',
              metadata: {
                action: 'deferred',
                urgency: currentTask.rhythm_urgency ?? null,
              },
            });
            trackEvent('rhythm_deferred_from_execution', {
              urgency: currentTask.rhythm_urgency ?? null,
              preferred_time: currentTask.preferred_time ?? null,
              difficulty_level: normalizeDifficultyLevel(currentTask),
            });
          } else {
            trackTaskSkipped(user.id, currentTask, {
              momentum_at_skip: result?.momentum,
            });
          }
        }

        if (action === 'skip') {
          setFollowUpSuggestion(null);
          setSkippedTaskId(currentTask.id);
          if (result?.message) {
            setErrorMessage(result.message);
          }
          if (result?.deferredUntil) {
            const delay = Math.max(
              0,
              new Date(result.deferredUntil).getTime() - Date.now(),
            );
            const existingTimer = deferTimers.current.get(currentTask.id);
            if (existingTimer) {
              clearTimeout(existingTimer);
            }
            const timer = setTimeout(() => {
              setSkippedTaskId((id) => (id === currentTask.id ? null : id));
              deferTimers.current.delete(currentTask.id);
              void loadQueue();
            }, delay);
            deferTimers.current.set(currentTask.id, timer);
          }
        } else {
          setSkippedTaskId(null);
          setSmartSelection(null);
          closeBreakdown({ trackAbandon: false });
        }

        const nextQueueState = await loadQueue();

        if (action === 'skip') {
          const nextTasks = (nextQueueState.tasks ?? []).filter((task) => task.id !== currentTask.id);
          const nextSession = nextQueueState.session ?? sessionState;
          const isPremium =
            profile?.subscription === 'premium' ||
            profile?.plan === 'premium' ||
            profile?.is_premium === true;
          const network = await NetInfo.fetch();
          const selection = await getSmartNextTask(nextTasks, profile, {
            ...nextSession,
            isPremium,
            isOnline: Boolean(network.isConnected),
          });

          if (selection?.task) {
            setSmartSelection({
              taskId: selection.task.id,
              reason: selection.reason,
              suggestBreakdown: selection.suggestBreakdown,
            });
            trackSmartSelectionShown(user.id, selection.task, selection.reason);
            if (selection.suggestBreakdown && __DEV__) console.log('[breakdown] auto open blocked');
          } else {
            setSmartSelection(null);
          }
        }
      } catch (error) {
        if (__DEV__) {
          console.warn(`[home] ${action} failed:`, error?.message ?? error);
        }
        setErrorMessage('That did not save. Try again.');
      }

      resetCardPosition();
    },
    [
      closeBreakdown,
      breakdownMeta,
      currentTask,
      isBreakdownOpen,
      loadQueue,
      profile,
      resetCardPosition,
      sessionState,
      user?.id,
    ],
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

  const lockInCurrentTask = useCallback(() => {
    if (!currentTask || isRhythmExecutionItem(currentTask)) return;
    const taskId = currentTask.id ?? currentTask.local_id ?? currentTask.remote_id;
    if (!taskId) return;
    router.push({ pathname: '/flow-state', params: { taskId: String(taskId) } });
  }, [currentTask, router]);

  useEffect(() => {
    cardTranslateX.value = 0;
    cardOpacity.value = 1;
  }, [currentTask?.id, cardOpacity, cardTranslateX]);

  useEffect(() => {
    if (__DEV__) console.log('[breakdown] task changed panel default closed');
    if (!currentTaskId) {
      return;
    }

    if (breakdownTaskId && breakdownTaskId !== currentTaskId) {
      closeBreakdown({ trackAbandon: false });
    }
  }, [breakdownTaskId, closeBreakdown, currentTaskId]);

  useEffect(() => {
    if (!currentTaskId || !breakdownTaskSignatureRef.current) {
      return;
    }
    const currentHash = hashText(normalizeTitle(currentTaskTitle));
    const stale =
      breakdownTaskSignatureRef.current.taskId === currentTaskId &&
      breakdownTaskSignatureRef.current.titleHash !== currentHash;
    if (!stale) return;
    setBreakdownSteps([]);
    setBreakdownMeta(null);
    setShownBreakdownVariantIds([]);
    setBreakdownMessage(null);
    setBreakdownTaskId(null);
    breakdownTaskSignatureRef.current = null;
    if (__DEV__) console.log('[task-edit] cleared stale breakdown true/false', true);
  }, [currentTaskId, currentTaskTitle]);

  useEffect(() => {
    if (!currentTaskId) return;
    if (isBreakdownMinimized || currentTaskSkipCount >= 2 || (sessionState?.consecutiveSkips ?? 0) >= 2) {
      if (__DEV__) console.log('[breakdown] auto open blocked');
    }
  }, [currentTaskId, currentTaskSkipCount, isBreakdownMinimized, sessionState?.consecutiveSkips]);

  useEffect(() => {
    if (!user?.id || !allBreakdownStepsComplete || completedBreakdownTrackedRef.current) {
      return;
    }

    trackBreakdownCompleted(
      user.id,
      completedBreakdownSteps,
      breakdownSteps.length,
      sessionState?.momentum,
    );
    completedBreakdownTrackedRef.current = true;
  }, [
    allBreakdownStepsComplete,
    breakdownSteps.length,
    completedBreakdownSteps,
    sessionState?.momentum,
    user?.id,
  ]);

  async function onDevSignOut() {
    const result = await signOut();
    if (!result.ok) {
      if (__DEV__) console.log('[auth] dev sign out error:', result.message);
      return;
    }

    if (__DEV__) console.log('[auth] dev sign out successful');
    router.replace('/(onboarding)');
  }

  async function addFollowUpTask() {
    if (!followUpSuggestion?.title || !user?.id) return;
    try {
      await createTaskFromDraft(
        {
          title: followUpSuggestion.title,
          category: 'focus',
          importance: 'a_lot',
          difficulty: '3',
          source: 'smart_follow_up',
          status: 'active',
          is_actionable: true,
        },
        { userId: user.id, source: 'smart_follow_up' },
      );
      trackEvent('smart_follow_up_added', {
        confidence_bucket: followUpSuggestion.confidence_bucket,
      });
      setFollowUpSuggestion(null);
      void loadQueue();
    } catch (error) {
      if (__DEV__) console.warn('[home] smart follow-up add failed:', error?.message ?? error);
      setErrorMessage('Could not add that next step. Try again.');
    }
  }

  function dismissFollowUpTask() {
    if (followUpSuggestion) {
      trackEvent('smart_follow_up_dismissed', {
        confidence_bucket: followUpSuggestion.confidence_bucket,
      });
    }
    setFollowUpSuggestion(null);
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
        scrollContent: {
          flexGrow: 1,
          paddingBottom: Math.max(insets.bottom, 10) + 104,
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
        homeMenuBackdrop: {
          ...StyleSheet.absoluteFillObject,
          zIndex: 20,
        },
        homeMenuPanel: {
          position: 'absolute',
          top: insets.top + 54,
          right: 20,
          width: 184,
          borderRadius: 16,
          padding: 7,
          backgroundColor: 'rgba(14, 18, 26, 0.98)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.13)',
          shadowColor: '#000000',
          shadowOpacity: 0.42,
          shadowRadius: 22,
          shadowOffset: { width: 0, height: 12 },
          zIndex: 30,
        },
        homeMenuItem: {
          minHeight: 42,
          borderRadius: 11,
          paddingHorizontal: 10,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
        },
        homeMenuItemText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '500',
          color: UI.text,
        },
        homeMenuItemSub: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
          marginTop: 1,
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
          marginBottom: 16,
        },
        greeting: {
          fontFamily: TYPE.sans,
          fontSize: 27,
          lineHeight: 33,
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
          marginBottom: 12,
        },
        windowCard: {
          padding: 14,
          borderRadius: 16,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.075)',
        },
        momentumLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          letterSpacing: 1.2,
          color: UI.faint,
        },
        momentumHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 8,
        },
        momentumRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          marginBottom: 10,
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
        momentumStateText: {
          fontFamily: TYPE.medium,
          fontSize: 11,
          fontWeight: '600',
          color: UI.blue2,
        },
        windowCopy: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 16,
          color: 'rgba(244, 247, 255, 0.56)',
        },
        executionDebugText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
          marginTop: 4,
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
          minHeight: 224,
          backgroundColor: UI.panel,
          borderRadius: 22,
          borderWidth: 1,
          borderColor: 'rgba(134, 183, 255, 0.16)',
          padding: 18,
          marginBottom: 18,
          overflow: 'hidden',
          shadowColor: '#000000',
          shadowOpacity: 0.45,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 16 },
        },
        stateCard: {
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          paddingVertical: 34,
        },
        stateTitle: {
          fontFamily: TYPE.medium,
          fontSize: 14,
          fontWeight: '600',
          color: UI.text,
          marginTop: 4,
        },
        stateCopy: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 16,
          color: UI.muted,
          textAlign: 'center',
        },
        selectionKicker: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          letterSpacing: 1.1,
          textTransform: 'uppercase',
          color: UI.blue2,
          marginBottom: 10,
        },
        categoryRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          marginBottom: 14,
        },
        categoryDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: UI.blue,
        },
        categoryText: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          fontWeight: '500',
          letterSpacing: 0.2,
          color: 'rgba(244, 247, 255, 0.48)',
        },
        taskTitle: {
          fontFamily: TYPE.sans,
          fontSize: 30,
          lineHeight: 36,
          fontWeight: '400',
          color: UI.text,
          marginBottom: 14,
          maxWidth: '100%',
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
        rhythmChip: {
          backgroundColor: 'rgba(86, 209, 174, 0.08)',
          borderColor: 'rgba(86, 209, 174, 0.20)',
        },
        rhythmChipText: {
          color: 'rgba(171, 245, 224, 0.82)',
        },
        smartReasonText: {
          marginTop: 14,
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 18,
          color: 'rgba(244, 247, 255, 0.58)',
        },
        breakdownPanel: {
          marginTop: 16,
          paddingTop: 14,
          borderTopWidth: 1,
          borderTopColor: 'rgba(255, 255, 255, 0.07)',
        },
        breakdownAutoMessage: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 16,
          color: UI.blue2,
          marginBottom: 10,
        },
        breakdownTopRow: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 9,
        },
        breakdownLabel: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 14,
          fontWeight: '600',
          color: UI.text,
        },
        breakdownProgressText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 13,
          color: UI.faint,
        },
        breakdownProgressTrack: {
          height: 3,
          borderRadius: 2,
          backgroundColor: 'rgba(255, 255, 255, 0.09)',
          overflow: 'hidden',
          marginBottom: 11,
        },
        breakdownProgressFill: {
          height: 3,
          borderRadius: 2,
          backgroundColor: UI.blue,
        },
        microStepRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 38,
          paddingVertical: 8,
          paddingHorizontal: 9,
          marginBottom: 6,
          borderRadius: 11,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.065)',
        },
        microStepRowDone: {
          opacity: 0.55,
        },
        microStepCheck: {
          width: 18,
          height: 18,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: 'rgba(134, 183, 255, 0.42)',
          backgroundColor: 'rgba(78, 139, 255, 0.08)',
        },
        microStepCheckDone: {
          backgroundColor: UI.blue,
          borderColor: UI.blue,
        },
        microStepText: {
          flex: 1,
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 16,
          color: 'rgba(244, 247, 255, 0.82)',
        },
        microStepTextDone: {
          color: 'rgba(244, 247, 255, 0.52)',
          textDecorationLine: 'line-through',
        },
        breakdownDonePrompt: {
          marginTop: 6,
          marginBottom: 2,
          paddingVertical: 8,
          paddingHorizontal: 10,
          borderRadius: 10,
          backgroundColor: 'rgba(78, 139, 255, 0.08)',
          borderWidth: 1,
          borderColor: 'rgba(104, 165, 255, 0.16)',
        },
        breakdownDonePromptText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 16,
          color: UI.blue2,
          textAlign: 'center',
        },
        doneButton: {
          flex: 1.25,
          height: 52,
          borderRadius: 14,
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
          fontSize: 13,
          fontWeight: '600',
          color: '#FFFFFF',
        },
        actionRow: {
          flexDirection: 'row',
          gap: 12,
          marginTop: 20,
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
          minHeight: 40,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryButtonInner: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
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
        queueDropdownShell: {
          borderRadius: 14,
          marginTop: 10,
          marginBottom: 8,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.08)',
          overflow: 'hidden',
        },
        queueDropdownButton: {
          minHeight: 34,
          paddingHorizontal: 10,
          paddingVertical: 6,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        },
        queueDropdownLeft: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          minHeight: 28,
          paddingRight: 8,
          flex: 1,
        },
        queueDropdownCount: {
          minWidth: 21,
          height: 21,
          borderRadius: 10,
          paddingHorizontal: 6,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(69, 132, 255, 0.14)',
          borderWidth: 1,
          borderColor: 'rgba(104, 165, 255, 0.18)',
        },
        queueDropdownCountText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 12,
          fontWeight: '600',
          color: UI.blue2,
          textAlign: 'center',
          includeFontPadding: false,
        },
        queueDropdownText: {
          flex: 1,
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 15,
          color: 'rgba(244, 247, 255, 0.52)',
        },
        queueEditButton: {
          width: 28,
          height: 28,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.06)',
        },
        previewCard: {
          paddingHorizontal: 12,
          paddingTop: 8,
          paddingBottom: 12,
          borderTopWidth: 1,
          borderTopColor: 'rgba(255, 255, 255, 0.06)',
        },
        previewSectionTitle: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 13,
          fontWeight: '600',
          color: 'rgba(244, 247, 255, 0.56)',
          letterSpacing: 0,
          marginBottom: 7,
        },
        previewHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 8,
        },
        previewHeaderLeft: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        },
        previewLabel: {
          fontFamily: TYPE.sans,
          fontSize: 8,
          fontWeight: '500',
          letterSpacing: 0.8,
          color: 'rgba(244, 247, 255, 0.42)',
          marginBottom: 5,
          textTransform: 'uppercase',
        },
        previewItem: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 34,
          paddingVertical: 7,
          paddingHorizontal: 9,
          marginBottom: 5,
          borderRadius: 10,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.055)',
        },
        previewTextWrap: {
          flex: 1,
          minHeight: 20,
          justifyContent: 'center',
        },
        previewTitle: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 17,
          fontWeight: '400',
          color: UI.text,
          opacity: 1,
          width: '100%',
          includeFontPadding: false,
        },
        previewMeta: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          fontWeight: '400',
          color: 'rgba(244, 247, 255, 0.45)',
          marginTop: 4,
        },
        moreText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
          paddingTop: 6,
        },
        currentPreviewText: {
          color: UI.blue2,
        },
        previewEmptyText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 17,
          fontWeight: '400',
          color: 'rgba(244, 247, 255, 0.5)',
          paddingTop: 2,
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
        followUpCard: {
          marginTop: 2,
          marginBottom: 12,
          padding: 12,
          borderRadius: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: 'rgba(104, 165, 255, 0.14)',
        },
        followUpLabel: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '600',
          color: UI.faint,
          marginBottom: 5,
        },
        followUpTitle: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 18,
          color: UI.text,
          marginBottom: 10,
        },
        followUpActions: {
          flexDirection: 'row',
          gap: 8,
        },
        followUpPrimary: {
          flex: 1,
          minHeight: 34,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(78, 139, 255, 0.18)',
          borderWidth: 1,
          borderColor: 'rgba(104, 165, 255, 0.28)',
        },
        followUpSecondary: {
          flex: 1,
          minHeight: 34,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        followUpActionText: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          fontWeight: '500',
          color: UI.text,
        },
      }),
    [insets],
  );

  const taskDifficulty = parseDifficulty(currentTask?.difficulty);

  return (
    <View style={stylesThemed.root}>
      <ScrollView
        contentContainerStyle={stylesThemed.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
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
            <Pressable
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Open Home menu"
              style={stylesThemed.iconButton}
              onPress={() => setHomeMenuOpen((open) => !open)}>
              <Feather name="menu" size={17} color={UI.text} />
            </Pressable>
          </View>
        </Animated.View>

        <Animated.View entering={FadeInUp.duration(400).delay(40)} style={stylesThemed.greetingBlock}>
          <Text style={stylesThemed.greeting}>{getGreeting()}</Text>
          <Text style={stylesThemed.greetingSub}>DROME has the next move ready.</Text>
        </Animated.View>

        <Animated.View entering={FadeInUp.duration(400).delay(90)} style={stylesThemed.section}>
          <View style={stylesThemed.windowCard}>
            <View style={stylesThemed.momentumHeader}>
              <Text style={stylesThemed.momentumLabel}>Work window</Text>
              <Text style={stylesThemed.momentumStateText}>{momentumLabel}</Text>
            </View>
            <View style={stylesThemed.momentumRow}>
              <View style={stylesThemed.momentumTrack}>
                <View
                  style={[
                    stylesThemed.momentumFill,
                    { width: `${Math.max(4, Math.min(100, momentumValue))}%` },
                  ]}
                />
              </View>
            </View>
            <Text style={stylesThemed.windowCopy}>{momentumSupportText}</Text>
          </View>
          {__DEV__ && currentTask ? (
            <Text style={stylesThemed.executionDebugText}>
              Level {normalizeDifficultyLevel(currentTask)} | score {selectedTaskScore}
            </Text>
          ) : null}
        </Animated.View>

        <View style={stylesThemed.spacer} />

        <Animated.View entering={FadeInUp.duration(400).delay(180)} style={stylesThemed.lowerBlock}>
        {isLoading ? (
          <View style={[stylesThemed.card, stylesThemed.stateCard]}>
            <ActivityIndicator color={UI.blue} />
            <Text style={stylesThemed.stateTitle}>Finding your next action...</Text>
            <Text style={stylesThemed.stateCopy}>DROME is checking what fits this window.</Text>
          </View>
        ) : (
          <Animated.View style={[stylesThemed.card, currentTask && cardAnimatedStyle]}>
            {currentTask ? (
              <>
                <Text style={stylesThemed.selectionKicker}>DROME selected</Text>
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
                  {getTimingLabel(currentTask) ? (
                    <View style={stylesThemed.chip}>
                      <Text style={stylesThemed.chipText}>{getTimingLabel(currentTask)}</Text>
                    </View>
                  ) : null}
                  {isRhythmExecutionItem(currentTask) && currentTask.rhythm_urgency ? (
                    <View style={[stylesThemed.chip, stylesThemed.rhythmChip]}>
                      <Text style={[stylesThemed.chipText, stylesThemed.rhythmChipText]}>
                        {currentTask.rhythm_urgency.charAt(0).toUpperCase() + currentTask.rhythm_urgency.slice(1)}
                      </Text>
                    </View>
                  ) : null}
                  <DifficultyDots
                    level={taskDifficulty}
                    color={UI.blue2}
                    muted="rgba(255, 255, 255, 0.14)"
                  />
                </View>
                {smartSelection?.taskId === currentTask.id && smartSelection?.reason ? (
                  <Text style={stylesThemed.smartReasonText}>{smartSelection.reason}</Text>
                ) : selectionSupportText ? (
                  <Text style={stylesThemed.smartReasonText}>{selectionSupportText}</Text>
                ) : null}

                {isBreakdownOpen ? (
                  <Animated.View
                    entering={FadeInUp.duration(260)}
                    style={stylesThemed.breakdownPanel}>
                    {breakdownMessage ? (
                      <Text style={stylesThemed.breakdownAutoMessage}>{breakdownMessage}</Text>
                    ) : null}
                    <View style={stylesThemed.breakdownTopRow}>
                      <Text style={stylesThemed.breakdownLabel}>Start here</Text>
                      <Text style={stylesThemed.breakdownProgressText}>
                        {completedBreakdownSteps} of {breakdownSteps.length} steps
                      </Text>
                    </View>
                    <View style={stylesThemed.breakdownProgressTrack}>
                      <View
                        style={[
                          stylesThemed.breakdownProgressFill,
                          {
                            width: breakdownSteps.length
                              ? `${(completedBreakdownSteps / breakdownSteps.length) * 100}%`
                              : '0%',
                          },
                        ]}
                      />
                    </View>
                    {isBreakdownLoading ? (
                      <ActivityIndicator color={UI.blue} />
                    ) : (
                      breakdownSteps.map((step) => (
                        <Pressable
                          key={step.id}
                          style={[
                            stylesThemed.microStepRow,
                            step.completed && stylesThemed.microStepRowDone,
                          ]}
                          onPress={() => toggleBreakdownStep(step.id)}>
                          <View
                            style={[
                              stylesThemed.microStepCheck,
                              step.completed && stylesThemed.microStepCheckDone,
                            ]}>
                            {step.completed ? (
                              <Feather name="check" size={11} color="#FFFFFF" />
                            ) : null}
                          </View>
                          <Text
                            style={[
                              stylesThemed.microStepText,
                              step.completed && stylesThemed.microStepTextDone,
                            ]}>
                            {step.text}
                          </Text>
                        </Pressable>
                      ))
                    )}
                    {allBreakdownStepsComplete ? (
                      <View style={stylesThemed.breakdownDonePrompt}>
                        <Text style={stylesThemed.breakdownDonePromptText}>
                          {isRhythmExecutionItem(currentTask) ? 'Mark this rhythm done?' : 'Mark this task done?'}
                        </Text>
                      </View>
                    ) : null}
                  </Animated.View>
                ) : null}
              </>
            ) : (
              <>
                <Text style={stylesThemed.emptyText}>
                  Your window is clear.
                </Text>
                <Text style={stylesThemed.emptySub}>Add one clear action or dump what is on your mind.</Text>
                <View style={stylesThemed.emptyActions}>
                  <Pressable
                    style={stylesThemed.emptyPrimary}
                    onPress={() => router.push('/input')}>
                    <Text style={stylesThemed.emptyPrimaryText}>Add task</Text>
                  </Pressable>
                  <Pressable
                    style={stylesThemed.emptySecondary}
                    onPress={() => router.push('/brain-dump')}>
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
                  <Text style={stylesThemed.doneButtonText}>{getPrimaryActionLabel(currentTask)}</Text>
                </View>
              </Pressable>

              <View style={stylesThemed.secondaryRow}>
                {isBreakdownOpen ? (
                  allBreakdownStepsComplete ? (
                    <Pressable
                      style={stylesThemed.secondaryButton}
                      onPress={() => closeBreakdown({ minimized: true })}
                      disabled={isAnimating || !currentTask}>
                      <View style={stylesThemed.secondaryButtonInner}>
                        <Feather name="chevron-up" size={13} color="rgba(244, 247, 255, 0.72)" />
                        <Text style={stylesThemed.secondaryText}>Minimize</Text>
                      </View>
                    </Pressable>
                  ) : (
                    <>
                      <Pressable
                        style={stylesThemed.secondaryButton}
                        onPress={() =>
                          openBreakdown(null, currentTask, {
                            variantType: BREAKDOWN_VARIANTS.smaller,
                            feedbackType: 'make_smaller',
                            forceRegenerate: true,
                          })
                        }
                        disabled={isAnimating || isBreakdownLoading || !currentTask}>
                        <Text style={stylesThemed.secondaryText}>Break down further</Text>
                      </Pressable>
                      <Pressable
                        style={stylesThemed.secondaryButton}
                        onPress={() =>
                          openBreakdown(null, currentTask, {
                            variantType: BREAKDOWN_VARIANTS.alternate,
                            feedbackType: 'try_another_way',
                            forceRegenerate: true,
                          })
                        }
                        disabled={isAnimating || isBreakdownLoading || !currentTask}>
                        <Text style={stylesThemed.secondaryText}>Try another way</Text>
                      </Pressable>
                      <Pressable
                        style={stylesThemed.secondaryButton}
                        onPress={() => closeBreakdown({ minimized: true })}
                        disabled={isAnimating || !currentTask}>
                        <View style={stylesThemed.secondaryButtonInner}>
                          <Feather name="chevron-up" size={13} color="rgba(244, 247, 255, 0.72)" />
                          <Text style={stylesThemed.secondaryText}>Minimize</Text>
                        </View>
                      </Pressable>
                    </>
                  )
                ) : (
                  <>
                    <Pressable
                      style={stylesThemed.secondaryButton}
                      onPress={() => animateCardOut('left', 'skip')}
                      disabled={isAnimating || !currentTask}>
                      <Text style={stylesThemed.secondaryText}>
                        {isRhythmExecutionItem(currentTask) ? 'Later' : 'Skip'}
                      </Text>
                    </Pressable>
                    {!isRhythmExecutionItem(currentTask) ? (
                      <Pressable
                        style={stylesThemed.secondaryButton}
                        onPress={lockInCurrentTask}
                        disabled={isAnimating || !currentTask}>
                        <Text style={stylesThemed.secondaryText}>Lock In</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      style={[stylesThemed.secondaryButton, { minHeight: 36 }]}
                      onPress={() => {
                        void openBreakdown();
                      }}
                      disabled={isAnimating || !currentTask}>
                      <Text style={stylesThemed.secondaryText}>Break it down</Text>
                    </Pressable>
                  </>
                )}
              </View>
            </View>
          </Animated.View>
        )}

        {errorMessage ? <Text style={stylesThemed.statusText}>{errorMessage}</Text> : null}

        {followUpSuggestion ? (
          <View style={stylesThemed.followUpCard}>
            <Text style={stylesThemed.followUpLabel}>Next step?</Text>
            <Text style={stylesThemed.followUpTitle}>{followUpSuggestion.title}</Text>
            <View style={stylesThemed.followUpActions}>
              <Pressable style={stylesThemed.followUpPrimary} onPress={addFollowUpTask}>
                <Text style={stylesThemed.followUpActionText}>Add task</Text>
              </Pressable>
              <Pressable style={stylesThemed.followUpSecondary} onPress={dismissFollowUpTask}>
                <Text style={stylesThemed.followUpActionText}>Not now</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {queue.length > 0 ? (
          <View style={stylesThemed.queueDropdownShell}>
            <View style={stylesThemed.queueDropdownButton}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Toggle queue preview"
                style={stylesThemed.queueDropdownLeft}
                onPress={() =>
                  setIsQueueOpen((isOpen) => {
                    const nextOpen = !isOpen;
                    if (nextOpen) {
                      trackQueueOpened(user?.id, queue.length);
                    }
                    return nextOpen;
                  })
                }>
                <Feather name="list" size={14} color={UI.faint} />
                <View style={stylesThemed.queueDropdownCount}>
                  <Text style={stylesThemed.queueDropdownCountText}>{queue.length}</Text>
                </View>
                <Text style={stylesThemed.queueDropdownText}>
                  {queue.length > 1 ? 'A few options are ready' : 'One action ready'}
                </Text>
                <Feather
                  name={isQueueOpen ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color={UI.muted}
                />
              </Pressable>
              <Pressable
                hitSlop={10}
                accessibilityLabel="Manage tasks"
                style={stylesThemed.queueEditButton}
                onPress={() => router.push('/tasks')}>
                <Feather name="edit-2" size={13} color={UI.muted} />
              </Pressable>
            </View>

            {isQueueOpen ? (
              <View style={stylesThemed.previewCard}>
                <Text style={stylesThemed.previewSectionTitle}>{getQueuePreviewTitle(queue.length)}</Text>

                {previewTasks.length > 0 ? (
                  previewTasks.map((task, index) => {
                    return (
                      <View key={stableItemKey(task, 'preview-task', index)} style={stylesThemed.previewItem}>
                        <View style={stylesThemed.previewTextWrap}>
                          <Text numberOfLines={2} style={stylesThemed.previewTitle}>
                            {getTaskTitle(task)}
                          </Text>
                        </View>
                      </View>
                    );
                  })
                ) : (
                  <Text style={stylesThemed.previewEmptyText}>No other tasks waiting.</Text>
                )}

                {remainingCount > 0 ? (
                  <Text style={stylesThemed.moreText}>+{remainingCount} waiting</Text>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {queue.length > 0 ? (
          <View style={stylesThemed.queueRow}>
            {queue.map((task, index) => (
              <View
                key={stableItemKey(task, 'queue-dot', index)}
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
      </ScrollView>

      {homeMenuOpen ? (
        <>
          <Pressable
            accessibilityLabel="Close Home menu"
            style={stylesThemed.homeMenuBackdrop}
            onPress={() => setHomeMenuOpen(false)}
          />
          <View style={stylesThemed.homeMenuPanel}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open all tasks"
              style={stylesThemed.homeMenuItem}
              onPress={() => {
                setHomeMenuOpen(false);
                router.push('/tasks');
              }}>
              <Feather name="list" size={16} color={UI.blue2} />
              <View>
                <Text style={stylesThemed.homeMenuItemText}>All tasks</Text>
                <Text style={stylesThemed.homeMenuItemSub}>Review what is waiting</Text>
              </View>
            </Pressable>
          </View>
        </>
      ) : null}

      <FloatingActionMenu
        onBrainDump={() => router.push('/brain-dump')}
        onFlowState={() => router.push('/flow-state')}
      />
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
