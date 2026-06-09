import { Feather } from '@expo/vector-icons';
import { useFocusEffect, usePreventRemove } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CoachMarkTour from '@/components/CoachMarkTour';
import { useAuth } from '@/utils/AuthContext';
import {
  FOCUS_SOUND_OPTIONS,
  getFocusSoundLabel,
  isLocalFocusSound,
  pauseFocusSound,
  resumeFocusSound,
  stopFocusSound,
  switchFocusSound,
} from '@/utils/focusSounds';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from '@/utils/localStore';
import { trackEvent } from '@/utils/analytics';
import {
  clearActiveFlowState,
  endFlowState,
  formatDuration,
  formatTimerMode,
  getActiveFlowState,
  saveActiveFlowState,
  startFlowState,
} from '@/utils/flowState';
import { isPremium } from '@/utils/subscription';
import { completeTask } from '@/utils/taskManager';

const UI = {
  bg: '#030508',
  panel: 'rgba(16, 22, 32, 0.92)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.12)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.36)',
  blue: '#86B7FF',
  cta: '#EDF4FF',
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
const FLOW_BLOCK_OPTIONS = [15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 90];
const BREAK_OPTIONS = [0, 5, 10, 15, 20];
const ROUND_OPTIONS = [1, 2, 3, 4, 5];
const TIMER_OPTIONS = [
  {
    mode: 'open_ended',
    label: 'Open-ended',
    subtext: 'No timer. Just lock in.',
    flowBlockMinutes: null,
    breakMinutes: null,
    rounds: null,
  },
  {
    mode: 'pomodoro',
    label: 'Pomodoro',
    subtext: '25 min flow - 5 min break - 4 rounds',
    flowBlockMinutes: 25,
    breakMinutes: 5,
    rounds: 4,
  },
  {
    mode: 'deep_flow',
    label: 'Deep Flow',
    subtext: '50 min flow - 10 min break - 2 rounds',
    flowBlockMinutes: 50,
    breakMinutes: 10,
    rounds: 2,
  },
  {
    mode: 'custom',
    label: 'Custom',
    subtext: 'Choose your flow block, breaks, and rounds.',
    flowBlockMinutes: 45,
    breakMinutes: 10,
    rounds: 2,
  },
];

function formatElapsed(startedAt, now) {
  const seconds = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
  return formatClockSeconds(seconds);
}

function formatClockSeconds(secondsValue) {
  const seconds = Math.max(0, Math.floor(Number(secondsValue ?? 0)));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const mm = String(minutes % 60).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function durationCopy(minutes) {
  return formatDuration(minutes);
}

function plannedTotalMinutes(flowBlockMinutes, breakMinutes, rounds) {
  const flow = Number(flowBlockMinutes ?? 0);
  const pause = Number(breakMinutes ?? 0);
  const count = Number(rounds ?? 0);
  if (!flow || !count) return null;
  return flow * count + pause * Math.max(count - 1, 0);
}

function formatPlannedDuration(minutes) {
  const value = Number(minutes ?? 0);
  if (!value) return '';
  const hours = Math.floor(value / 60);
  const remainder = value % 60;
  if (!hours) return `${remainder} min`;
  if (!remainder) return `${hours}h`;
  return `${hours}h ${remainder}m`;
}

function timerSummary({ flowBlockMinutes, breakMinutes, rounds }) {
  if (!flowBlockMinutes || !rounds) return null;
  const breakCount = breakMinutes > 0 ? Math.max(rounds - 1, 0) : 0;
  const total = plannedTotalMinutes(flowBlockMinutes, breakMinutes, rounds);
  const blockCopy = `${rounds} flow ${rounds === 1 ? 'block' : 'blocks'}`;
  const breakCopy = breakCount === 0 ? 'no breaks' : `${breakCount} ${breakCount === 1 ? 'break' : 'breaks'}`;
  return `${blockCopy} - ${breakCopy} - ${formatPlannedDuration(total)} total`;
}

function timerLabel(mode) {
  return TIMER_OPTIONS.find((option) => option.mode === mode)?.label ?? 'Open-ended';
}

function getRouteParam(value) {
  return Array.isArray(value) ? value[0] : value;
}

function taskMatchesId(task, taskId) {
  if (!task || !taskId) return false;
  return [task.id, task.local_id, task.remote_id, task.task_id]
    .filter(Boolean)
    .map(String)
    .includes(String(taskId));
}

function matchedTaskIdType(task, taskId) {
  if (!task || !taskId) return null;
  const target = String(taskId);
  for (const key of ['id', 'local_id', 'remote_id', 'task_id']) {
    if (task[key] != null && String(task[key]) === target) {
      return key;
    }
  }
  return null;
}

function isTimedFlow(flow) {
  return flow?.timer_mode && flow.timer_mode !== 'open_ended' && Number(flow.flow_block_minutes) > 0 && Number(flow.rounds) > 0;
}

function phaseDurationMinutes(flow, phase) {
  if (phase === 'break') return Number(flow?.break_minutes ?? 0);
  if (phase === 'flow') return Number(flow?.flow_block_minutes ?? 0);
  return 0;
}

function phaseElapsedSeconds(flow, now) {
  const started = new Date(flow?.phase_started_at ?? flow?.started_at).getTime();
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.floor((now - started) / 1000));
}

function remainingSeconds(flow, now) {
  const duration = phaseDurationMinutes(flow, flow?.current_phase) * 60;
  if (!duration) return 0;
  return Math.max(0, duration - phaseElapsedSeconds(flow, now));
}

function phaseTitle(flow) {
  if (!isTimedFlow(flow)) return 'Open-ended';
  const round = Number(flow.current_round ?? 1);
  const rounds = Number(flow.rounds ?? 1);
  if (flow.current_phase === 'break') return `Break ${round} of ${Math.max(rounds - 1, 1)}`;
  if (flow.current_phase === 'complete') return 'Flow State complete.';
  return `Flow ${round} of ${rounds}`;
}

function transitionTimedFlow(flow, now) {
  if (!isTimedFlow(flow) || flow.current_phase === 'complete') return flow;

  let next = { ...flow };
  let guard = 0;

  while (guard < 20) {
    guard += 1;
    const phase = next.current_phase ?? 'flow';
    const durationMinutes = phaseDurationMinutes(next, phase);
    if (!durationMinutes) {
      if (phase === 'break') {
        next = {
          ...next,
          current_phase: 'flow',
          current_round: Math.min(Number(next.current_round ?? 1) + 1, Number(next.rounds ?? 1)),
          phase_started_at: new Date(now).toISOString(),
        };
        continue;
      }
      return next;
    }

    const phaseStartMs = new Date(next.phase_started_at ?? next.started_at).getTime();
    if (!Number.isFinite(phaseStartMs)) return next;
    const phaseEndMs = phaseStartMs + durationMinutes * 60000;
    if (now < phaseEndMs) return next;

    const round = Number(next.current_round ?? 1);
    const rounds = Number(next.rounds ?? 1);
    const breakMinutes = Number(next.break_minutes ?? 0);
    const from = phase;
    let to = phase;

    if (phase === 'flow') {
      const completedRounds = Math.max(Number(next.completed_rounds ?? 0), round);
      if (round >= rounds) {
        to = 'complete';
        next = {
          ...next,
          current_phase: 'complete',
          completed_rounds: completedRounds,
          actual_flow_minutes: Number(next.actual_flow_minutes ?? 0) + durationMinutes,
          phase_started_at: new Date(phaseEndMs).toISOString(),
        };
      } else if (breakMinutes > 0) {
        to = 'break';
        next = {
          ...next,
          current_phase: 'break',
          completed_rounds: completedRounds,
          actual_flow_minutes: Number(next.actual_flow_minutes ?? 0) + durationMinutes,
          phase_started_at: new Date(phaseEndMs).toISOString(),
        };
      } else {
        to = 'flow';
        next = {
          ...next,
          current_phase: 'flow',
          current_round: round + 1,
          completed_rounds: completedRounds,
          actual_flow_minutes: Number(next.actual_flow_minutes ?? 0) + durationMinutes,
          phase_started_at: new Date(phaseEndMs).toISOString(),
        };
      }
    } else if (phase === 'break') {
      to = 'flow';
      next = {
        ...next,
        current_phase: 'flow',
        current_round: Math.min(round + 1, rounds),
        actual_break_minutes: Number(next.actual_break_minutes ?? 0) + durationMinutes,
        phase_started_at: new Date(phaseEndMs).toISOString(),
      };
    }

    if (__DEV__) {
      if (__DEV__) console.log('[flow-state-timer] phase changed', {
        from,
        to,
        round: next.current_round,
      });
      if (to === 'complete' && __DEV__) console.log('[flow-state-timer] completed');
    }
    if (next.current_phase === 'complete') return next;
  }

  return next;
}

function completionSummary(flow) {
  const rounds = Number(flow?.completed_rounds ?? flow?.rounds ?? 0);
  return `You finished ${rounds} flow ${rounds === 1 ? 'block' : 'blocks'}.`;
}

function completedTaskCopy(flow) {
  return flow?.completed_task === true ? 'Task completed' : 'Task not marked complete';
}

function bucketCount(value) {
  return String(Math.min(Number(value ?? 0), 5));
}

function endMetrics(flow, now) {
  const phase = flow?.current_phase ?? 'flow';
  const partialMinutes = Math.floor(phaseElapsedSeconds(flow, now) / 60);
  return {
    currentRound: flow?.current_round ?? 1,
    currentPhase: phase,
    completedRounds: flow?.completed_rounds ?? 0,
    actualFlowMinutes: Number(flow?.actual_flow_minutes ?? 0) + (phase === 'flow' ? partialMinutes : 0),
    actualBreakMinutes: Number(flow?.actual_break_minutes ?? 0) + (phase === 'break' ? partialMinutes : 0),
    phaseStartedAt: flow?.phase_started_at ?? flow?.started_at ?? null,
  };
}

function getTaskId(task) {
  const candidate = task?.remote_id ?? task?.id ?? null;
  return UUID_PATTERN.test(String(candidate ?? '')) ? candidate : null;
}

function WheelLikePicker({ label, options, value, suffix = '', onChange }) {
  return (
    <View style={styles.pickerGroup}>
      <Text style={styles.pickerLabel}>{label}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pickerOptions}>
        {options.map((option) => {
          const active = option === value;
          return (
            <Pressable
              key={option}
              style={[styles.pickerOption, active && styles.pickerOptionActive]}
              onPress={() => onChange(option)}>
              <Text style={[styles.pickerOptionText, active && styles.pickerOptionTextActive]}>
                {option}{suffix ? ` ${suffix}` : ''}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export default function FlowStateScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const startInFlightRef = useRef(false);
  const summaryViewedRef = useRef(false);
  const completeTaskInFlightRef = useRef(false);
  const [activeFlow, setActiveFlow] = useState(null);
  const [endedSummary, setEndedSummary] = useState(null);
  const [activeTasks, setActiveTasks] = useState([]);
  const [selectedTaskId, setSelectedTaskId] = useState(null);
  const [entryMode, setEntryMode] = useState('task');
  const [focusLabel, setFocusLabel] = useState('');
  const [message, setMessage] = useState(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isEnding, setIsEnding] = useState(false);
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [phaseMessage, setPhaseMessage] = useState(null);
  const [timerMode, setTimerMode] = useState('open_ended');
  const [customFlowBlockMinutes, setCustomFlowBlockMinutes] = useState(45);
  const [customBreakMinutes, setCustomBreakMinutes] = useState(10);
  const [customRounds, setCustomRounds] = useState(2);
  const [soundChoice, setSoundChoice] = useState('none');
  const [soundPlaybackState, setSoundPlaybackState] = useState('stopped');
  const [premiumAllowed, setPremiumAllowed] = useState(null);
  const [isCompletingTask, setIsCompletingTask] = useState(false);
  const [now, setNow] = useState(Date.now());
  const routeTaskId = getRouteParam(params.taskId);

  useEffect(() => {
    if (__DEV__) {
      console.log('[flow-state-route]', {
        hasRouteTaskId: Boolean(routeTaskId),
        premiumAllowed,
      });
    }
  }, [premiumAllowed, routeTaskId]);

  const isActive = Boolean(activeFlow && !activeFlow.ended_at && !endedSummary);
  const activeFlowId = activeFlow?.id ?? null;
  const activeFlowSoundChoice = activeFlow?.sound_choice ?? 'none';
  const activeFlowEndedAt = activeFlow?.ended_at ?? null;
  usePreventRemove(isActive, () => setConfirmExitOpen(true));

  useEffect(() => {
    if (!user?.id) {
      setPremiumAllowed(null);
      return undefined;
    }

    let mounted = true;
    async function checkPremiumAccess() {
      const allowed = await isPremium(user.id);
      if (!mounted) return;
      setPremiumAllowed(allowed);
      if (!allowed) {
        trackEvent('premium_gate_shown', {
          source: 'flow_state',
          feature_gate: 'flow_state',
        });
        router.replace({ pathname: '/paywall', params: { source: 'flow_state', feature_gate: 'flow_state' } });
      }
    }

    void checkPremiumAccess();
    return () => {
      mounted = false;
    };
  }, [router, user?.id]);

  useFocusEffect(
    useCallback(() => {
      let mounted = true;
      async function load() {
        if (premiumAllowed !== true) {
          setActiveFlow(null);
          setActiveTasks([]);
          return;
        }
        const current = await getActiveFlowState();
        if (__DEV__) console.log('[flow-state] screen restore active id', current?.id ?? null);
        if (!mounted) return;
        let active = current;
        if (current?.user_id && user?.id && current.user_id !== user.id) {
          await clearActiveFlowState();
          if (!mounted) return;
          active = null;
          setActiveFlow(null);
        } else {
          setActiveFlow(active);
        }
        if (active || !user?.id) return;
        const items = await getLocalItems(LOCAL_COLLECTIONS.tasks, user.id);
        if (!mounted) return;
        const allActiveTasks = items
          .map(materializeLocalItem)
          .filter((task) => task?.status === 'active' && !task.deleted_at);
        const routedTask = routeTaskId ? allActiveTasks.find((task) => taskMatchesId(task, routeTaskId)) : null;
        if (__DEV__) {
          console.log('[flow-state-route] task lookup', {
            hasRouteTaskId: Boolean(routeTaskId),
            availableTaskCount: allActiveTasks.length,
            matchedTask: Boolean(routedTask),
            matchedIdType: matchedTaskIdType(routedTask, routeTaskId),
            premiumAllowed,
          });
        }
        const tasks = routedTask
          ? [routedTask, ...allActiveTasks.filter((task) => !taskMatchesId(task, routeTaskId)).slice(0, 9)]
          : allActiveTasks.slice(0, 10);
        setActiveTasks(tasks);
        setEntryMode(tasks.length > 0 ? 'task' : 'label');
        setSelectedTaskId(routedTask?.id ?? tasks[0]?.id ?? null);
        if (routeTaskId && !routedTask) {
          setMessage('That task is not available for Flow State.');
        }
      }
      void load();
      return () => {
        mounted = false;
      };
    }, [premiumAllowed, routeTaskId, user?.id]),
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!activeFlowId || activeFlowEndedAt || endedSummary) {
      void stopFocusSound();
      setSoundPlaybackState('stopped');
      return undefined;
    }

    let mounted = true;
    async function startSound() {
      const result = await switchFocusSound(activeFlowSoundChoice);
      if (!mounted) return;
      setSoundPlaybackState(result?.playbackState ?? (isLocalFocusSound(activeFlowSoundChoice) ? 'playing' : 'stopped'));
      if (!result?.ok && result?.cancelled !== true) {
        setSoundPlaybackState('unavailable');
        setMessage('Sound could not start, so Flow State will stay silent.');
      }
    }

    void startSound();
    return () => {
      mounted = false;
      void stopFocusSound();
    };
  }, [activeFlowEndedAt, activeFlowId, activeFlowSoundChoice, endedSummary]);

  useEffect(() => {
    if (!endedSummary || summaryViewedRef.current) return;
    summaryViewedRef.current = true;
    trackEvent('flow_state_summary_viewed', {
      timer_mode: endedSummary.timer_mode ?? 'open_ended',
      duration_bucket: endedSummary.duration_minutes < 1
        ? 'under_1m'
        : endedSummary.duration_minutes < 15
          ? '1_14m'
          : endedSummary.duration_minutes < 60
            ? '15_59m'
            : '60m_plus',
      completed_rounds_bucket: bucketCount(endedSummary.completed_rounds),
      ended_reason: endedSummary.ended_reason ?? 'manual',
    });
  }, [endedSummary]);

  useEffect(() => {
    if (!isTimedFlow(activeFlow) || activeFlow?.ended_at || endedSummary) return;
    if (__DEV__) {
      if (__DEV__) console.log('[flow-state-timer] tick recalculated', {
        phase: activeFlow.current_phase ?? 'flow',
        round: activeFlow.current_round ?? 1,
      });
    }

    const next = transitionTimedFlow(activeFlow, now);
    if (
      next.current_phase !== activeFlow.current_phase ||
      next.current_round !== activeFlow.current_round ||
      next.phase_started_at !== activeFlow.phase_started_at
    ) {
      setActiveFlow(next);
      void saveActiveFlowState(next);
      if (next.current_phase === 'break') {
        setPhaseMessage({ title: 'Break time.', copy: 'Step away for a moment.' });
      } else if (next.current_phase === 'flow' && activeFlow.current_phase === 'break') {
        setPhaseMessage({ title: 'Next flow block.', copy: 'Come back to one thing.' });
      } else if (next.current_phase === 'complete') {
        setPhaseMessage(null);
      }
    }
  }, [activeFlow, endedSummary, now]);

  const selectedTask = useMemo(
    () => activeTasks.find((task) => task.id === selectedTaskId) ?? null,
    [activeTasks, selectedTaskId],
  );

  const selectedTimerConfig = useMemo(() => {
    if (timerMode === 'custom') {
      const total = plannedTotalMinutes(customFlowBlockMinutes, customBreakMinutes, customRounds);
      return {
        timerMode: 'custom',
        flowBlockMinutes: customFlowBlockMinutes,
        breakMinutes: customBreakMinutes,
        rounds: customRounds,
        plannedTotalMinutes: total,
      };
    }
    const preset = TIMER_OPTIONS.find((option) => option.mode === timerMode) ?? TIMER_OPTIONS[0];
    const total = plannedTotalMinutes(preset.flowBlockMinutes, preset.breakMinutes, preset.rounds);
    return {
      timerMode: preset.mode,
      flowBlockMinutes: preset.flowBlockMinutes,
      breakMinutes: preset.breakMinutes,
      rounds: preset.rounds,
      plannedTotalMinutes: total,
    };
  }, [customBreakMinutes, customFlowBlockMinutes, customRounds, timerMode]);

  function selectSoundChoice(nextSoundChoice) {
    setSoundChoice(nextSoundChoice);
    setMessage(null);
    trackEvent('flow_state_sound_selected', {
      sound_choice: nextSoundChoice,
      source: 'flow_state_setup',
    });
  }

  async function pauseActiveSound() {
    const result = await pauseFocusSound();
    setSoundPlaybackState(result?.playbackState ?? 'paused');
    if (!result?.ok) {
      setMessage('Sound is unavailable right now.');
      return;
    }
    setMessage(null);
    trackEvent('flow_state_sound_paused', {
      sound_choice: activeFlowSoundChoice,
    });
  }

  async function resumeActiveSound() {
    const result = await resumeFocusSound();
    setSoundPlaybackState(result?.playbackState ?? 'playing');
    if (!result?.ok) {
      setMessage('Sound could not restart, so Flow State will stay silent.');
      return;
    }
    setMessage(null);
    trackEvent('flow_state_sound_resumed', {
      sound_choice: activeFlowSoundChoice,
    });
  }

  async function beginFlowState() {
    if (__DEV__) console.log('[flow-state] start button pressed');
    if (startInFlightRef.current || isStarting) {
      if (__DEV__) console.log('[flow-state] start ignored in-flight');
      return;
    }
    if (premiumAllowed !== true) {
      setMessage('Premium is needed for Flow State.');
      trackEvent('premium_feature_blocked', {
        feature: 'flow_state',
        source: 'flow_state_start',
      });
      router.push({ pathname: '/paywall', params: { source: 'flow_state', feature_gate: 'flow_state' } });
      return;
    }
    const label = focusLabel.trim();
    if (entryMode === 'label' && !label) {
      setMessage("Name what you're locking into.");
      return;
    }
    if (entryMode === 'task' && !selectedTask) {
      setMessage("Name what you're locking into.");
      setEntryMode('label');
      return;
    }

    startInFlightRef.current = true;
    setIsStarting(true);
    setMessage(null);
    try {
      const record = await startFlowState({
        taskId: entryMode === 'task' ? getTaskId(selectedTask) : null,
        focusLabel: entryMode === 'label' ? label : null,
        displayLabel: entryMode === 'task' ? selectedTask?.title : label,
        soundChoice,
        ...selectedTimerConfig,
      });
      setActiveFlow(record);
    } catch (error) {
      console.warn('[flow-state] start failed', error?.message ?? error);
      setMessage('Flow State could not start right now.');
    } finally {
      startInFlightRef.current = false;
      setIsStarting(false);
    }
  }

  async function endCurrentFlow(reason = 'manual', options = {}) {
    if (__DEV__) console.log('[flow-state] end pressed', { reason });
    if (__DEV__) console.log('[flow-state] end button pressed id', activeFlow?.id ?? null);
    if (!activeFlow?.id || isEnding) return;
    setIsEnding(true);
    try {
      const metrics = endMetrics(activeFlow, now);
      const ended = await endFlowState(activeFlow.id, {
        ...metrics,
        endedReason: reason,
        completedTask: options.completedTask === true,
      });
      if (!ended?.id) {
        setMessage('Flow State could not end right now.');
        return;
      }
      if (__DEV__) console.log('[flow-state] end success');
      setActiveFlow(ended);
      setEndedSummary(ended);
      summaryViewedRef.current = false;
      setConfirmExitOpen(false);
    } finally {
      setIsEnding(false);
    }
  }

  async function completeActiveTaskAndEnd() {
    if (!activeFlow?.task_id || !user?.id || completeTaskInFlightRef.current || isCompletingTask || isEnding) {
      return;
    }

    completeTaskInFlightRef.current = true;
    setIsCompletingTask(true);
    setMessage(null);
    try {
      await completeTask(activeFlow.task_id, user.id);
      await endCurrentFlow('completed', { completedTask: true });
    } catch (error) {
      if (__DEV__) {
        console.warn('[flow-state] task completion failed', error?.message ?? error);
      }
      setMessage('Task could not be completed right now.');
    } finally {
      completeTaskInFlightRef.current = false;
      setIsCompletingTask(false);
    }
  }

  function skipBreak() {
    if (!activeFlow || activeFlow.current_phase !== 'break') return;
    if (__DEV__) console.log('[flow-state-timer] skip break');
    setPhaseMessage({ title: 'Next flow block.', copy: 'Come back to one thing.' });
    const next = {
      ...activeFlow,
      current_phase: 'flow',
      current_round: Math.min(Number(activeFlow.current_round ?? 1) + 1, Number(activeFlow.rounds ?? 1)),
      actual_break_minutes: Number(activeFlow.actual_break_minutes ?? 0) + Math.floor(phaseElapsedSeconds(activeFlow, now) / 60),
      phase_started_at: new Date().toISOString(),
    };
    setActiveFlow(next);
    void saveActiveFlowState(next);
  }

  async function startAnother() {
    await endCurrentFlow(activeFlow?.current_phase === 'complete' ? 'completed' : 'manual');
    setEndedSummary(null);
    setActiveFlow(null);
    setPhaseMessage(null);
    summaryViewedRef.current = false;
  }

  if (endedSummary) {
    const completed = endedSummary.ended_reason === 'completed';
    const timed = endedSummary.timer_mode !== 'open_ended';
    return (
      <View style={[styles.root, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}>
        <Text style={styles.kicker}>Flow State</Text>
        <Text style={styles.title}>{completed ? 'Flow State complete.' : 'Flow State ended.'}</Text>
        <Text style={styles.subtitle}>
          {completed ? completionSummary(endedSummary) : `You stayed with this for ${durationCopy(endedSummary.duration_minutes)}.`}
        </Text>
        <View style={styles.summaryGrid}>
          <View style={styles.summaryCard}>
            <Text style={styles.panelLabel}>Duration</Text>
            <Text style={styles.summaryValue}>{durationCopy(endedSummary.duration_minutes)}</Text>
          </View>
          <View style={styles.summaryCard}>
            <Text style={styles.panelLabel}>Timer</Text>
            <Text style={styles.summaryValue}>{formatTimerMode(endedSummary.timer_mode)}</Text>
          </View>
          <View style={styles.summaryCard}>
            <Text style={styles.panelLabel}>Sound</Text>
            <Text style={styles.summaryValue}>{getFocusSoundLabel(endedSummary.sound_choice)}</Text>
          </View>
          {timed ? (
            <View style={styles.summaryCard}>
              <Text style={styles.panelLabel}>Flow blocks</Text>
              <Text style={styles.summaryValue}>{Number(endedSummary.completed_rounds ?? 0)}</Text>
            </View>
          ) : null}
          {endedSummary.task_id ? (
            <View style={styles.summaryCard}>
              <Text style={styles.panelLabel}>Task</Text>
              <Text style={styles.summaryValue}>{completedTaskCopy(endedSummary)}</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.bottomActions}>
          <Pressable style={styles.primaryButton} onPress={() => router.replace('/(app)')}>
            <Text style={styles.primaryText}>Done</Text>
          </Pressable>
          <Pressable
            style={[styles.secondaryButton, styles.fullWidthButton]}
            onPress={() => {
              setEndedSummary(null);
              setActiveFlow(null);
              setPhaseMessage(null);
              summaryViewedRef.current = false;
            }}>
            <Text style={styles.secondaryText}>Start another</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (activeFlow) {
    const label = activeFlow.display_label ?? activeFlow.focus_label ?? 'Flow State';
    const activeSoundLabel = getFocusSoundLabel(activeFlow.sound_choice);
    const activeLocalSound = isLocalFocusSound(activeFlow.sound_choice);
    const ownMusic = activeFlow.sound_choice === 'own_music';
    const soundStatus = soundPlaybackState === 'paused'
      ? 'Paused'
      : soundPlaybackState === 'unavailable'
        ? 'Sound unavailable'
        : 'Playing';
    const activeTimerSummary = timerSummary({
      flowBlockMinutes: activeFlow.flow_block_minutes,
      breakMinutes: activeFlow.break_minutes,
      rounds: activeFlow.rounds,
    });
    const timed = isTimedFlow(activeFlow);
    const complete = activeFlow.current_phase === 'complete';
    const countdown = remainingSeconds(activeFlow, now);
    return (
      <View style={[styles.root, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}>
        <Text style={styles.kicker}>Flow State</Text>
        <Text style={styles.title}>{complete ? 'Flow State complete.' : "You're locked in."}</Text>
        <Text style={styles.focusLabel}>{label}</Text>
        <Text style={styles.phaseTitle}>{phaseTitle(activeFlow)}</Text>
        <Text style={styles.timer}>
          {timed && !complete ? formatClockSeconds(countdown) : formatElapsed(activeFlow.started_at, now)}
        </Text>
        {timed && !complete ? (
          <Text style={styles.elapsedText}>Elapsed {formatElapsed(activeFlow.started_at, now)}</Text>
        ) : null}
        <Text style={styles.subtitle}>
          {complete ? 'You finished your planned lock-in.' : 'Stay with one thing.'}
        </Text>

        {phaseMessage && !complete ? (
          <View style={styles.phaseMessage}>
            <Text style={styles.phaseMessageTitle}>{phaseMessage.title}</Text>
            <Text style={styles.phaseMessageCopy}>{phaseMessage.copy}</Text>
          </View>
        ) : null}

        <View style={styles.soundPanel}>
          <Text style={styles.panelLabel}>Timer</Text>
          <Text style={styles.panelValue}>{timerLabel(activeFlow.timer_mode)}</Text>
          <Text style={styles.panelHint}>{activeTimerSummary ?? 'No timer. Just lock in.'}</Text>
        </View>

        {activeLocalSound ? (
          <View style={styles.soundControlPanel}>
            <View style={styles.soundControlText}>
              <Text style={styles.panelLabel}>Sound</Text>
              <Text style={styles.panelValue}>{activeSoundLabel}</Text>
              <Text style={styles.panelHint}>{soundStatus}</Text>
            </View>
            <Pressable
              style={styles.soundControlButton}
              onPress={soundPlaybackState === 'paused' || soundPlaybackState === 'unavailable' ? resumeActiveSound : pauseActiveSound}>
              <Text style={styles.soundControlButtonText}>
                {soundPlaybackState === 'paused' || soundPlaybackState === 'unavailable' ? 'Play sound' : 'Pause sound'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {ownMusic ? (
          <View style={styles.soundControlPanel}>
            <View style={styles.soundControlText}>
              <Text style={styles.panelLabel}>Sound</Text>
              <Text style={styles.panelValue}>Use your own music</Text>
              <Text style={styles.panelHint}>Keep your music playing outside DROME.</Text>
            </View>
          </View>
        ) : null}

        {message ? <Text style={styles.message}>{message}</Text> : null}

        <View style={styles.bottomActions}>
          {complete ? (
            <>
              {activeFlow.task_id ? (
                <Pressable style={styles.primaryButton} onPress={completeActiveTaskAndEnd} disabled={isEnding || isCompletingTask}>
                  <Text style={styles.primaryText}>{isCompletingTask ? 'Completing...' : 'Complete task'}</Text>
                </Pressable>
              ) : null}
              <Pressable style={activeFlow.task_id ? [styles.secondaryButton, styles.fullWidthButton] : styles.primaryButton} onPress={() => endCurrentFlow('completed')} disabled={isEnding || isCompletingTask}>
                <Text style={activeFlow.task_id ? styles.secondaryText : styles.primaryText}>{isEnding ? 'Ending...' : 'Done'}</Text>
              </Pressable>
              <Pressable style={[styles.secondaryButton, styles.fullWidthButton]} onPress={startAnother} disabled={isEnding || isCompletingTask}>
                <Text style={styles.secondaryText}>Start another</Text>
              </Pressable>
            </>
          ) : (
            <>
              {activeFlow.task_id ? (
                <Pressable style={styles.primaryButton} onPress={completeActiveTaskAndEnd} disabled={isEnding || isCompletingTask}>
                  <Text style={styles.primaryText}>{isCompletingTask ? 'Completing...' : 'Complete task'}</Text>
                </Pressable>
              ) : null}
              {activeFlow.current_phase === 'break' ? (
                <Pressable style={[styles.secondaryButton, styles.fullWidthButton]} onPress={skipBreak} disabled={isEnding || isCompletingTask}>
                  <Text style={styles.secondaryText}>Skip break</Text>
                </Pressable>
              ) : null}
              <Pressable style={activeFlow.task_id ? [styles.secondaryButton, styles.fullWidthButton] : styles.primaryButton} onPress={() => endCurrentFlow('manual')} disabled={isEnding || isCompletingTask}>
                <Text style={activeFlow.task_id ? styles.secondaryText : styles.primaryText}>{isEnding ? 'Ending...' : 'End Flow State'}</Text>
              </Pressable>
            </>
          )}
        </View>

        <Modal visible={confirmExitOpen} transparent animationType="fade" onRequestClose={() => setConfirmExitOpen(false)}>
          <View style={styles.modalOverlay}>
            <View style={styles.confirmCard}>
              <Text style={styles.confirmTitle}>Leave Flow State?</Text>
              <Text style={styles.confirmText}>Your work period will still be tracked.</Text>
              <View style={styles.confirmActions}>
                <Pressable style={styles.secondaryButton} onPress={() => setConfirmExitOpen(false)}>
                  <Text style={styles.secondaryText}>Stay</Text>
                </Pressable>
                <Pressable style={styles.confirmPrimary} onPress={() => endCurrentFlow('back')} disabled={isEnding}>
                  <Text style={styles.primaryText}>End Flow State</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.entryContent, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled">
      <Text style={styles.kicker}>Flow State</Text>
      <Text style={styles.title}>Lock into one thing.</Text>
      <Text style={styles.subtitle}>{"Choose what you're focusing on. DROME will keep the space clean."}</Text>

      <CoachMarkTour
        tourKey="flow_state"
        steps={[
          {
            targetLabel: 'Flow State setup',
            title: 'Lock into one thing.',
            body: 'Choose what you want to work on without juggling the full list.',
            placement: 'center',
          },
          {
            targetLabel: 'Timer options',
            title: 'Pick your lock-in style.',
            body: 'Use open-ended, Pomodoro, Deep Flow, or custom flow/break blocks.',
            placement: 'bottom',
          },
          {
            targetLabel: 'Sound',
            title: 'Control the room.',
            body: 'Choose a sound or use your own music before starting.',
            placement: 'bottom',
          },
          {
            targetLabel: 'Start Flow State',
            title: 'Start small.',
            body: 'DROME helps you begin. You can end when you need to.',
            placement: 'bottom',
          },
        ]}
      />

      <View style={styles.circlePrompt}>
        <View style={styles.circlePromptText}>
          <Text style={styles.panelLabel}>Want to lock in with others?</Text>
          <Text style={styles.panelHint}>CIRCLE is a quiet accountability room.</Text>
        </View>
        <Pressable style={styles.circlePromptButton} onPress={() => router.push('/circle')}>
          <Text style={styles.circlePromptButtonText}>Open CIRCLE</Text>
        </Pressable>
      </View>

      <View style={styles.modeRow}>
        <Pressable
          style={[styles.modeButton, entryMode === 'task' && styles.modeButtonActive]}
          onPress={() => {
            setEntryMode('task');
            setMessage(null);
          }}>
          <Text style={[styles.modeText, entryMode === 'task' && styles.modeTextActive]}>Pick existing task</Text>
        </Pressable>
        <Pressable
          style={[styles.modeButton, entryMode === 'label' && styles.modeButtonActive]}
          onPress={() => {
            setEntryMode('label');
            setMessage(null);
          }}>
          <Text style={[styles.modeText, entryMode === 'label' && styles.modeTextActive]}>Quick focus label</Text>
        </Pressable>
      </View>

      {entryMode === 'task' && activeTasks.length > 0 ? (
        <View style={styles.taskList}>
          {activeTasks.map((task) => (
            <Pressable
              key={task.id}
              style={[styles.taskRow, selectedTaskId === task.id && styles.taskRowActive]}
              onPress={() => {
                setSelectedTaskId(task.id);
                setMessage(null);
              }}>
              <Text numberOfLines={2} style={styles.taskTitle}>{task.title}</Text>
              <Feather name={selectedTaskId === task.id ? 'check' : 'arrow-right'} size={15} color={UI.faint} />
            </Pressable>
          ))}
        </View>
      ) : (
        <>
          <TextInput
            value={focusLabel}
            onChangeText={(value) => {
              setFocusLabel(value);
              setMessage(null);
            }}
            placeholder="What are you locking into?"
            placeholderTextColor={UI.faint}
            style={styles.input}
          />
          <Text style={styles.examples}>study, clean room, design, write</Text>
        </>
      )}

      <View style={styles.timerSection}>
        <Text style={styles.sectionTitle}>How do you want to lock in?</Text>
        <View style={styles.timerGrid}>
          {TIMER_OPTIONS.map((option) => {
            const active = timerMode === option.mode;
            const summary = option.mode === 'open_ended'
              ? option.subtext
              : timerSummary({
                  flowBlockMinutes: option.mode === 'custom' ? customFlowBlockMinutes : option.flowBlockMinutes,
                  breakMinutes: option.mode === 'custom' ? customBreakMinutes : option.breakMinutes,
                  rounds: option.mode === 'custom' ? customRounds : option.rounds,
                }) ?? option.subtext;
            return (
              <Pressable
                key={option.mode}
                style={[styles.timerCard, active && styles.timerCardActive]}
                onPress={() => {
                  setTimerMode(option.mode);
                  setMessage(null);
                }}>
                <View style={styles.timerCardHeader}>
                  <Text style={[styles.timerCardTitle, active && styles.timerCardTitleActive]}>{option.label}</Text>
                  {active ? <Feather name="check" size={14} color={UI.blue} /> : null}
                </View>
                <Text style={styles.timerCardSubtext}>{option.subtext}</Text>
                {option.mode !== 'open_ended' ? <Text style={styles.timerCardSummary}>{summary}</Text> : null}
              </Pressable>
            );
          })}
        </View>

        {timerMode === 'custom' ? (
          <View style={styles.customTimerPanel}>
            <WheelLikePicker
              label="Flow block"
              options={FLOW_BLOCK_OPTIONS}
              value={customFlowBlockMinutes}
              suffix="min"
              onChange={setCustomFlowBlockMinutes}
            />
            <WheelLikePicker
              label="Break"
              options={BREAK_OPTIONS}
              value={customBreakMinutes}
              suffix="min"
              onChange={setCustomBreakMinutes}
            />
            <WheelLikePicker
              label="Rounds"
              options={ROUND_OPTIONS}
              value={customRounds}
              onChange={setCustomRounds}
            />
          </View>
        ) : null}

        <Text style={styles.timerSummaryText}>
          {selectedTimerConfig.timerMode === 'open_ended'
            ? 'No timer. Just lock in.'
            : timerSummary({
                flowBlockMinutes: selectedTimerConfig.flowBlockMinutes,
                breakMinutes: selectedTimerConfig.breakMinutes,
                rounds: selectedTimerConfig.rounds,
              })}
        </Text>
      </View>

      <View style={styles.soundSection}>
        <Text style={styles.sectionTitle}>Sound</Text>
        <View style={styles.soundGrid}>
          {FOCUS_SOUND_OPTIONS.map((option) => {
            const active = soundChoice === option.value;
            return (
              <Pressable
                key={option.value}
                style={[styles.soundCard, active && styles.soundCardActive]}
                onPress={() => selectSoundChoice(option.value)}>
                <View style={styles.timerCardHeader}>
                  <Text style={[styles.timerCardTitle, active && styles.timerCardTitleActive]}>{option.label}</Text>
                  {active ? <Feather name="check" size={14} color={UI.blue} /> : null}
                </View>
                <Text style={styles.timerCardSubtext}>{option.subtext}</Text>
              </Pressable>
            );
          })}
        </View>
        {soundChoice === 'own_music' ? (
          <Text style={styles.timerSummaryText}>Open your usual music app, start your playlist, then return to DROME.</Text>
        ) : null}
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <View style={styles.entryActions}>
        <Pressable style={styles.secondaryButton} onPress={() => router.back()}>
          <Text style={styles.secondaryText}>Cancel</Text>
        </Pressable>
        <Pressable style={styles.startButton} onPress={beginFlowState} disabled={isStarting}>
          <Text style={styles.primaryText}>Start Flow State</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: UI.bg,
    paddingHorizontal: 22,
  },
  entryContent: {
    flexGrow: 1,
  },
  kicker: {
    color: UI.faint,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
    marginBottom: 18,
  },
  title: {
    color: UI.text,
    fontSize: 30,
    fontWeight: '600',
    marginBottom: 10,
  },
  subtitle: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 26,
  },
  focusLabel: {
    color: UI.blue,
    fontSize: 18,
    marginBottom: 36,
  },
  timer: {
    color: UI.text,
    fontSize: 58,
    fontWeight: '300',
    letterSpacing: 1,
    marginBottom: 10,
  },
  phaseTitle: {
    color: UI.blue,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 12,
  },
  elapsedText: {
    color: UI.faint,
    fontSize: 12,
    marginTop: -4,
    marginBottom: 12,
  },
  phaseMessage: {
    padding: 14,
    borderRadius: 16,
    backgroundColor: 'rgba(134, 183, 255, 0.09)',
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.24)',
    marginTop: -10,
    marginBottom: 18,
  },
  phaseMessageTitle: {
    color: UI.text,
    fontSize: 15,
    fontWeight: '700',
  },
  phaseMessageCopy: {
    color: UI.muted,
    fontSize: 12,
    marginTop: 4,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  circlePrompt: {
    minHeight: 70,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  circlePromptText: {
    flex: 1,
  },
  circlePromptButton: {
    minHeight: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.36)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  circlePromptButtonText: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '700',
  },
  modeButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: UI.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  modeButtonActive: {
    borderColor: 'rgba(112, 160, 255, 0.42)',
    backgroundColor: 'rgba(78, 139, 255, 0.12)',
  },
  modeText: {
    color: UI.muted,
    fontSize: 12,
    textAlign: 'center',
  },
  modeTextActive: {
    color: UI.blue,
  },
  taskList: {
    gap: 8,
  },
  taskRow: {
    minHeight: 52,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 13,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  taskRowActive: {
    borderColor: 'rgba(134, 183, 255, 0.45)',
    backgroundColor: 'rgba(134, 183, 255, 0.1)',
  },
  taskTitle: {
    flex: 1,
    color: UI.text,
    fontSize: 13,
  },
  input: {
    minHeight: 52,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 14,
    color: UI.text,
    fontSize: 15,
  },
  examples: {
    color: UI.faint,
    fontSize: 12,
    marginTop: 10,
  },
  timerSection: {
    marginTop: 22,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.08)',
  },
  sectionTitle: {
    color: UI.text,
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 12,
  },
  timerGrid: {
    gap: 9,
  },
  timerCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  timerCardActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.11)',
  },
  timerCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  timerCardTitle: {
    color: UI.text,
    fontSize: 14,
    fontWeight: '700',
  },
  timerCardTitleActive: {
    color: UI.blue,
  },
  timerCardSubtext: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 5,
  },
  timerCardSummary: {
    color: UI.blue,
    fontSize: 12,
    marginTop: 8,
  },
  customTimerPanel: {
    marginTop: 12,
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    backgroundColor: 'rgba(255, 255, 255, 0.035)',
    padding: 12,
  },
  pickerGroup: {
    gap: 8,
  },
  pickerLabel: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  pickerOptions: {
    gap: 8,
    paddingRight: 2,
  },
  pickerOption: {
    minWidth: 58,
    height: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: UI.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
  },
  pickerOptionActive: {
    borderColor: 'rgba(134, 183, 255, 0.5)',
    backgroundColor: 'rgba(134, 183, 255, 0.16)',
  },
  pickerOptionText: {
    color: UI.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  pickerOptionTextActive: {
    color: UI.text,
  },
  timerSummaryText: {
    color: UI.blue,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 12,
  },
  soundSection: {
    marginTop: 22,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.08)',
  },
  soundGrid: {
    gap: 9,
  },
  soundCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  soundCardActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.11)',
  },
  message: {
    color: UI.blue,
    fontSize: 12,
    marginTop: 14,
  },
  entryActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 'auto',
    paddingTop: 22,
  },
  startButton: {
    flex: 1.4,
    height: 50,
    borderRadius: 16,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButton: {
    height: 50,
    borderRadius: 16,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: {
    color: '#08111F',
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryButton: {
    flex: 1,
    height: 50,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    color: UI.text,
    fontSize: 14,
    fontWeight: '600',
  },
  soundPanel: {
    padding: 16,
    borderRadius: 18,
    backgroundColor: UI.panel,
    borderWidth: 1,
    borderColor: UI.border,
    marginBottom: 24,
  },
  soundControlPanel: {
    minHeight: 72,
    borderRadius: 18,
    backgroundColor: UI.panel,
    borderWidth: 1,
    borderColor: UI.border,
    marginBottom: 18,
    paddingHorizontal: 15,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  soundControlText: {
    flex: 1,
  },
  soundControlButton: {
    minWidth: 108,
    height: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.36)',
    backgroundColor: 'rgba(134, 183, 255, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  soundControlButtonText: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '700',
  },
  panelLabel: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  panelValue: {
    color: UI.text,
    fontSize: 18,
    marginTop: 8,
  },
  panelHint: {
    color: UI.faint,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
  },
  summaryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 4,
    marginBottom: 24,
  },
  summaryCard: {
    width: '48%',
    minHeight: 92,
    borderRadius: 18,
    backgroundColor: UI.panel,
    borderWidth: 1,
    borderColor: UI.border,
    padding: 14,
    justifyContent: 'space-between',
  },
  summaryValue: {
    color: UI.text,
    fontSize: 18,
    fontWeight: '700',
    marginTop: 10,
  },
  bottomActions: {
    marginTop: 'auto',
    gap: 10,
  },
  fullWidthButton: {
    flex: 0,
    width: '100%',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.62)',
    justifyContent: 'center',
    padding: 22,
  },
  confirmCard: {
    backgroundColor: '#101620',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: UI.border,
    padding: 18,
  },
  confirmTitle: {
    color: UI.text,
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 8,
  },
  confirmText: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 18,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 10,
  },
  confirmPrimary: {
    flex: 1.2,
    height: 50,
    borderRadius: 16,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
