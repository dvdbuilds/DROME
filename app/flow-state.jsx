import { Feather } from '@expo/vector-icons';
import { useFocusEffect, usePreventRemove } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { LOCAL_COLLECTIONS, getLocalItems, materializeLocalItem } from '@/utils/localStore';
import { endFlowState, getActiveFlowState, startFlowState } from '@/utils/flowState';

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

function formatElapsed(startedAt, now) {
  const seconds = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const mm = String(minutes % 60).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function durationCopy(minutes) {
  const value = Number(minutes ?? 0);
  return value < 1 ? '<1 min' : `${value} min`;
}

function getTaskId(task) {
  const candidate = task?.remote_id ?? task?.id ?? null;
  return UUID_PATTERN.test(String(candidate ?? '')) ? candidate : null;
}

export default function FlowStateScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const startInFlightRef = useRef(false);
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
  const [now, setNow] = useState(Date.now());

  const isActive = Boolean(activeFlow && !activeFlow.ended_at && !endedSummary);
  usePreventRemove(isActive, () => setConfirmExitOpen(true));

  useFocusEffect(
    useCallback(() => {
      let mounted = true;
      async function load() {
        const current = await getActiveFlowState();
        if (__DEV__) console.log('[flow-state] screen restore active id', current?.id ?? null);
        if (!mounted) return;
        setActiveFlow(current);
        if (current || !user?.id) return;
        const items = await getLocalItems(LOCAL_COLLECTIONS.tasks, user.id);
        if (!mounted) return;
        const tasks = items
          .map(materializeLocalItem)
          .filter((task) => task?.status === 'active' && !task.deleted_at)
          .slice(0, 10);
        setActiveTasks(tasks);
        setEntryMode(tasks.length > 0 ? 'task' : 'label');
        setSelectedTaskId(tasks[0]?.id ?? null);
      }
      void load();
      return () => {
        mounted = false;
      };
    }, [user?.id]),
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const selectedTask = useMemo(
    () => activeTasks.find((task) => task.id === selectedTaskId) ?? null,
    [activeTasks, selectedTaskId],
  );

  async function beginFlowState() {
    if (__DEV__) console.log('[flow-state] start button pressed');
    if (startInFlightRef.current || isStarting) {
      if (__DEV__) console.log('[flow-state] start ignored in-flight');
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
        soundChoice: 'none',
      });
      setActiveFlow(record);
    } catch (error) {
      if (__DEV__) console.warn('[flow-state] start failed', error?.message ?? error);
      setMessage('Flow State could not start right now.');
    } finally {
      startInFlightRef.current = false;
      setIsStarting(false);
    }
  }

  async function endCurrentFlow() {
    console.log('[flow-state] end button pressed id', activeFlow?.id ?? null);
    if (!activeFlow?.id || isEnding) return;
    setIsEnding(true);
    try {
      const ended = await endFlowState(activeFlow.id);
      if (!ended?.id) {
        setMessage('Flow State could not end right now.');
        return;
      }
      setActiveFlow(ended);
      setEndedSummary(ended);
      setConfirmExitOpen(false);
    } finally {
      setIsEnding(false);
    }
  }

  if (endedSummary) {
    return (
      <View style={[styles.root, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}>
        <Text style={styles.kicker}>Flow State</Text>
        <Text style={styles.title}>Flow State ended</Text>
        <Text style={styles.subtitle}>You stayed with this for {durationCopy(endedSummary.duration_minutes)}.</Text>
        <Pressable style={styles.primaryButton} onPress={() => router.replace('/(app)')}>
          <Text style={styles.primaryText}>Back to DROME</Text>
        </Pressable>
      </View>
    );
  }

  if (activeFlow) {
    const label = activeFlow.display_label ?? activeFlow.focus_label ?? 'Flow State';
    return (
      <View style={[styles.root, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 24 }]}>
        <Text style={styles.kicker}>Flow State</Text>
        <Text style={styles.title}>{"You're locked in."}</Text>
        <Text style={styles.focusLabel}>{label}</Text>
        <Text style={styles.timer}>{formatElapsed(activeFlow.started_at, now)}</Text>
        <Text style={styles.subtitle}>Stay with one thing.</Text>

        <View style={styles.soundPanel}>
          <Text style={styles.panelLabel}>Sound</Text>
          <Text style={styles.panelValue}>None</Text>
          <Text style={styles.panelHint}>Brown noise, rain, coffee shop, library, and lo-fi room can come later.</Text>
        </View>

        {/* TODO: Add task completion here after Flow State can call the existing task completion path without widening sync risk. */}
        <View style={styles.bottomActions}>
          <Pressable style={styles.primaryButton} onPress={endCurrentFlow} disabled={isEnding}>
            <Text style={styles.primaryText}>End Flow State</Text>
          </Pressable>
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
                <Pressable style={styles.confirmPrimary} onPress={endCurrentFlow} disabled={isEnding}>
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
  modeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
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
  bottomActions: {
    marginTop: 'auto',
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
