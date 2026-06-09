import { Feather } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { trackTaskCompleted } from '@/utils/analytics';
import {
  formatDateInput,
  formatTimeInput,
  getTodayDateString,
  getTomorrowDateString,
  isPastDate,
  isPastDateTime,
  isValidDateString,
  isValidTimeString,
  normalizeTaskDueDate,
  parseTimeInput,
} from '@/utils/dateTime';
import {
  completeTask as completeTaskLocalFirst,
  deleteTask as deleteTaskLocalFirst,
  getActiveQueue,
  updateTask as updateTaskLocalFirst,
} from '@/utils/taskManager';
import { trackWorkActivity } from '@/utils/workPeriods';
import { stableItemKey } from '@/utils/dedupe';
import { refreshWidgetSnapshotForUser } from '@/utils/widgetSnapshot';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.45)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

const CATEGORIES = ['focus', 'routine', 'learning', 'health', 'personal'];
const PRIORITIES = [
  { label: 'Low', value: 'kinda', difficulty: '1' },
  { label: 'Medium', value: 'a_lot', difficulty: '3' },
  { label: 'High', value: 'critical', difficulty: '5' },
];
const ESTIMATES = [
  { label: '5 min', value: 5 },
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '1 hour', value: 60 },
];
const TIME_OPTIONS = ['anytime', 'morning', 'afternoon', 'evening', 'night'];
const DATE_OPTIONS = [
  { label: 'No date', value: 'none' },
  { label: 'Today', value: 'today' },
  { label: 'Tomorrow', value: 'tomorrow' },
];

function dateValue(option) {
  if (option === 'none') return null;
  if (option === 'today') return getTodayDateString();
  if (option === 'tomorrow') return getTomorrowDateString();
  return null;
}

function dateOptionForTask(task) {
  if (!task?.due_date) return 'none';
  const formatted = formatDateInput(task.due_date);
  if (formatted === getTodayDateString()) return 'today';
  if (formatted === getTomorrowDateString()) return 'tomorrow';
  return 'custom';
}

export default function TasksScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const { user } = useAuth();

  const [tasks, setTasks] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState(null);
  const [datePickerTaskId, setDatePickerTaskId] = useState(null);
  const [timePickerTaskId, setTimePickerTaskId] = useState(null);
  const [dateDraft, setDateDraft] = useState('');
  const [timeDraft, setTimeDraft] = useState('');
  const [pickerError, setPickerError] = useState(null);
  const [expandedTaskId, setExpandedTaskId] = useState(null);

  const fetchTasks = useCallback(async () => {
    if (!user?.id) {
      setTasks([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setMessage(null);

    try {
      const data = await getActiveQueue(user.id, { includeFutureRhythms: true });
      setTasks(data ?? []);
      setIsLoading(false);
    } catch (error) {
      setIsLoading(false);
      if (__DEV__) {
        console.warn('[tasks] fetch failed:', error.message ?? error);
      }
      setMessage('Could not load cloud tasks. Showing what is saved on this device.');
    }
  }, [user?.id]);

  useFocusEffect(
    useCallback(() => {
      void fetchTasks();
    }, [fetchTasks]),
  );

  async function updateTask(taskId, patch) {
    try {
      const nextPatch = {
        ...patch,
        updated_at: patch.updated_at ?? new Date().toISOString(),
      };
      if (__DEV__) {
        if (__DEV__) console.log('[task-edit] task updated', {
          taskId,
          changedFields: Object.keys(patch),
        });
      }
      updateLocalTask(taskId, nextPatch);
      await updateTaskLocalFirst(taskId, user.id, nextPatch);
      void refreshWidgetSnapshotForUser(user.id, { source: 'tasks_update' });
      if (nextPatch.status === 'completed' || nextPatch.status === 'archived') {
        setTasks((items) => items.filter((task) => task.id !== taskId));
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[tasks] update failed:', error.message ?? error);
      }
      setMessage("Saved on this device. Will sync when you're online.");
    }
  }

  function updateLocalTask(taskId, patch) {
    setTasks((items) =>
      items.map((task) => (task.id === taskId ? { ...task, ...patch } : task)),
    );
  }

  function moveTask(taskId, direction) {
    setTasks((items) => {
      const index = items.findIndex((task) => task.id === taskId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= items.length) {
        return items;
      }

      const next = [...items];
      const [task] = next.splice(index, 1);
      next.splice(nextIndex, 0, task);
      return next;
    });
  }

  const datePickerTask = tasks.find((task) => task.id === datePickerTaskId) ?? null;
  const timePickerTask = tasks.find((task) => task.id === timePickerTaskId) ?? null;

  function openTaskDatePicker(task) {
    setDateDraft(formatDateInput(task?.due_date) || getTodayDateString());
    setPickerError(null);
    setDatePickerTaskId(task.id);
  }

  function openTaskTimePicker(task) {
    setTimeDraft(parseTimeInput(task?.due_time) || '09:00');
    setPickerError(null);
    setTimePickerTaskId(task.id);
  }

  function taskSummary(task) {
    return [
      task.status ?? 'active',
      task.category,
      task.importance === 'critical' ? 'high' : task.importance === 'a_lot' ? 'medium' : 'low',
      task.estimated_minutes ? `${task.estimated_minutes} min` : null,
      task.due_date ? formatDateInput(task.due_date) : null,
      task.due_time,
      task.preferred_time && task.preferred_time !== 'anytime' ? task.preferred_time : null,
    ].filter(Boolean);
  }

  function dateDraftAsDate() {
    const safe = isValidDateString(dateDraft) ? dateDraft : getTodayDateString();
    return new Date(`${safe}T12:00:00`);
  }

  function timeDraftAsDate() {
    const safe = isValidTimeString(timeDraft) ? timeDraft : '09:00';
    const [hour, minute] = safe.split(':').map(Number);
    const date = new Date();
    date.setHours(hour, minute, 0, 0);
    return date;
  }

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
          paddingTop: insets.top,
        },
        scroll: {
          flexGrow: 1,
          paddingHorizontal: 18,
          paddingBottom: Math.max(insets.bottom, 16) + 180,
        },
        header: {
          height: 52,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 12,
        },
        back: {
          position: 'absolute',
          left: 0,
          width: 34,
          height: 34,
          borderRadius: 17,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        title: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
        },
        sub: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
          marginBottom: 14,
        },
        card: {
          borderRadius: 16,
          padding: 12,
          marginBottom: 12,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        top: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          marginBottom: 10,
        },
        titleButton: {
          flex: 1,
          minHeight: 38,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          justifyContent: 'center',
        },
        taskTitle: {
          flex: 1,
          fontFamily: TYPE.medium,
          fontSize: 14,
          fontWeight: '600',
          color: UI.text,
        },
        summaryRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 7,
          marginBottom: 10,
        },
        summaryPill: {
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 999,
          overflow: 'hidden',
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        input: {
          flex: 1,
          minHeight: 38,
          borderRadius: 11,
          paddingHorizontal: 10,
          paddingVertical: 8,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
          fontFamily: TYPE.sans,
          fontSize: 14,
          color: UI.text,
        },
        iconButton: {
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        row: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 7,
          marginBottom: 9,
        },
        pill: {
          paddingHorizontal: 9,
          paddingVertical: 7,
          borderRadius: 9,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        pillActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.28)',
          borderColor: UI.borderBlue,
        },
        pillText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
        },
        pillTextActive: {
          color: UI.text,
          fontWeight: '500',
        },
        actions: {
          flexDirection: 'row',
          gap: 8,
          marginTop: 2,
        },
        action: {
          flex: 1,
          minHeight: 36,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        actionPrimary: {
          backgroundColor: 'rgba(78, 139, 255, 0.26)',
          borderColor: UI.borderBlue,
        },
        actionDanger: {
          borderColor: 'rgba(255, 105, 105, 0.20)',
        },
        actionText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
        },
        empty: {
          borderRadius: 16,
          padding: 16,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        emptyText: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          color: UI.text,
        },
        message: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
          marginBottom: 10,
        },
        modalBackdrop: {
          flex: 1,
          justifyContent: 'flex-end',
          paddingBottom: Math.max(insets.bottom, 12),
          backgroundColor: 'rgba(0, 0, 0, 0.56)',
        },
        modalKeyboard: {
          width: '100%',
        },
        modalSheet: {
          maxHeight: Math.max(360, screenHeight - insets.top - Math.max(insets.bottom, 16) - 44),
          padding: 18,
          paddingBottom: 18,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          backgroundColor: 'rgba(18, 23, 33, 0.97)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        modalContent: {
          paddingBottom: 4,
        },
        modalTitle: {
          fontFamily: TYPE.medium,
          fontSize: 16,
          fontWeight: '700',
          color: UI.text,
          marginBottom: 12,
        },
        modalGrid: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 12,
        },
      }),
    [insets, screenHeight],
  );

  return (
    <KeyboardAvoidingView
      style={stylesThemed.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={stylesThemed.scroll}
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}>
      <View style={stylesThemed.header}>
        <Pressable style={stylesThemed.back} hitSlop={12} onPress={() => router.back()}>
          <Feather name="arrow-left" size={18} color={UI.text} />
        </Pressable>
        <Text style={stylesThemed.title}>Manage Tasks</Text>
      </View>

      <Text style={stylesThemed.sub}>Keep the focus list clean without changing the flow.</Text>
      {message ? <Text style={stylesThemed.message}>{message}</Text> : null}

      {isLoading ? (
        <ActivityIndicator color={UI.blue} />
      ) : tasks.length === 0 ? (
        <View style={stylesThemed.empty}>
          <Text style={stylesThemed.emptyText}>No active tasks right now.</Text>
        </View>
      ) : (
        tasks.map((task, index) => (
          <View key={stableItemKey(task, 'task-manager', index)} style={stylesThemed.card}>
            <View style={stylesThemed.top}>
              <Pressable
                style={stylesThemed.titleButton}
                onPress={() =>
                  setExpandedTaskId((current) => (current === task.id ? null : task.id))
                }>
                <Text style={stylesThemed.taskTitle} numberOfLines={2}>
                  {task.title?.trim() || 'Untitled task'}
                </Text>
                <Feather
                  name={expandedTaskId === task.id ? 'chevron-up' : 'chevron-down'}
                  size={15}
                  color={UI.muted}
                />
              </Pressable>
              <Pressable
                style={stylesThemed.iconButton}
                disabled={index === 0}
                onPress={() => moveTask(task.id, -1)}>
                <Feather name="arrow-up" size={14} color={index === 0 ? UI.faint : UI.muted} />
              </Pressable>
              <Pressable
                style={stylesThemed.iconButton}
                disabled={index === tasks.length - 1}
                onPress={() => moveTask(task.id, 1)}>
                <Feather
                  name="arrow-down"
                  size={14}
                  color={index === tasks.length - 1 ? UI.faint : UI.muted}
                />
              </Pressable>
            </View>

            <Pressable
              style={stylesThemed.summaryRow}
              onPress={() =>
                setExpandedTaskId((current) => (current === task.id ? null : task.id))
              }>
              {taskSummary(task).map((value, summaryIndex) => (
                <Text key={`${task.id}-${value}-${summaryIndex}`} style={stylesThemed.summaryPill}>
                  {value}
                </Text>
              ))}
            </Pressable>

            {expandedTaskId === task.id ? (
              <>
                <TextInput
                  value={task.title}
                  onChangeText={(title) => updateLocalTask(task.id, { title })}
                  onEndEditing={() => updateTask(task.id, { title: task.title.trim() })}
                  style={[stylesThemed.input, { marginBottom: 10 }]}
                />

            <View style={stylesThemed.row}>
              {CATEGORIES.map((category) => {
                const active = task.category === category;
                return (
                  <Pressable
                    key={category}
                    style={[stylesThemed.pill, active && stylesThemed.pillActive]}
                    onPress={() => updateTask(task.id, { category })}>
                    <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextActive]}>
                      {category}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={stylesThemed.row}>
              {PRIORITIES.map((priority) => {
                const active = task.importance === priority.value;
                return (
                  <Pressable
                    key={priority.value}
                    style={[stylesThemed.pill, active && stylesThemed.pillActive]}
                    onPress={() =>
                      updateTask(task.id, {
                        importance: priority.value,
                        difficulty: priority.difficulty,
                      })
                    }>
                    <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextActive]}>
                      {priority.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={stylesThemed.row}>
              {ESTIMATES.map((estimate) => {
                const active = Number(task.estimated_minutes) === estimate.value;
                return (
                  <Pressable
                    key={estimate.value}
                    style={[stylesThemed.pill, active && stylesThemed.pillActive]}
                    onPress={() =>
                      updateTask(task.id, {
                        estimated_minutes: active ? null : estimate.value,
                      })
                    }>
                    <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextActive]}>
                      {estimate.label}
                    </Text>
                  </Pressable>
                );
              })}
              <TextInput
                value={task.estimated_minutes ? String(task.estimated_minutes) : ''}
                onChangeText={(value) =>
                  updateLocalTask(task.id, {
                    estimated_minutes: value.replace(/[^0-9]/g, ''),
                  })
                }
                onEndEditing={() =>
                  updateTask(task.id, {
                    estimated_minutes: Number(task.estimated_minutes) || null,
                  })
                }
                keyboardType="number-pad"
                style={[stylesThemed.input, { flexBasis: 96, flexGrow: 0 }]}
                placeholder="Custom"
                placeholderTextColor={UI.faint}
              />
            </View>

            <View style={stylesThemed.row}>
              {DATE_OPTIONS.map((option) => {
                const active = dateOptionForTask(task) === option.value;
                return (
                  <Pressable
                    key={option.value}
                    style={[stylesThemed.pill, active && stylesThemed.pillActive]}
                    onPress={() =>
                      updateTask(
                        task.id,
                        option.value === 'none'
                          ? { due_date: null, due_time: null }
                          : { due_date: dateValue(option.value) },
                      )
                    }>
                    <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextActive]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
              <TextInput
                value={formatDateInput(task.due_date)}
                onChangeText={(value) =>
                  updateLocalTask(task.id, {
                    due_date: value.replace(/[^0-9-]/g, '').slice(0, 10),
                  })
                }
                onEndEditing={() =>
                  {
                    const value = String(task.due_date ?? '');
                    if (!value) {
                      updateTask(task.id, { due_date: null });
                    } else if (!isValidDateString(value)) {
                      setMessage('Use YYYY-MM-DD.');
                    } else if (isPastDate(value)) {
                      setMessage('Pick today or a future date.');
                    } else {
                      updateTask(task.id, { due_date: normalizeTaskDueDate(value) });
                    }
                  }
                }
                onFocus={() => openTaskDatePicker(task)}
                keyboardType="numbers-and-punctuation"
                style={[stylesThemed.input, { flexBasis: 118, flexGrow: 0 }]}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={UI.faint}
              />
            </View>

            <View style={stylesThemed.row}>
              {TIME_OPTIONS.map((time) => {
                const active = (task.preferred_time ?? 'anytime') === time;
                return (
                  <Pressable
                    key={time}
                    style={[stylesThemed.pill, active && stylesThemed.pillActive]}
                    onPress={() => updateTask(task.id, { preferred_time: time, due_time: null })}>
                    <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextActive]}>
                      {time}
                    </Text>
                  </Pressable>
                );
              })}
              <TextInput
                value={task.due_time ?? ''}
                onChangeText={(value) =>
                  updateLocalTask(task.id, {
                    due_time: formatTimeInput(value),
                  })
                }
                onEndEditing={() =>
                  {
                    const value = String(task.due_time ?? '');
                    if (!value) {
                      updateTask(task.id, { due_time: null });
                    } else if (!isValidTimeString(value)) {
                      setMessage('Use HH:MM.');
                    } else if (task.due_date && isPastDateTime(task.due_date, value)) {
                      setMessage('Pick a future time.');
                    } else {
                      updateTask(task.id, { due_time: parseTimeInput(value) });
                    }
                  }
                }
                onFocus={() => openTaskTimePicker(task)}
                keyboardType="numbers-and-punctuation"
                style={[stylesThemed.input, { flexBasis: 96, flexGrow: 0 }]}
                placeholder="HH:MM"
                placeholderTextColor={UI.faint}
              />
            </View>
              </>
            ) : null}

            <View style={stylesThemed.actions}>
              <Pressable
                style={[stylesThemed.action, stylesThemed.actionPrimary]}
                onPress={async () => {
                  try {
                    const result = await completeTaskLocalFirst(task.id, user.id);
                    setTasks((items) => items.filter((item) => item.id !== task.id));
                    if (!result?.alreadyCompleted) {
                      void trackWorkActivity('task_completed', { userId: user?.id, momentum: result?.momentum });
                      trackTaskCompleted(user?.id, result?.task ?? task, {});
                    }
                    void refreshWidgetSnapshotForUser(user.id, { source: 'tasks_complete' });
                  } catch (error) {
                    if (__DEV__) {
                      console.warn('[tasks] complete failed:', error.message ?? error);
                    }
                    setMessage("Saved on this device. Will sync when you're online.");
                  }
                }}>
                <Text style={stylesThemed.actionText}>Complete</Text>
              </Pressable>
              <Pressable
                style={stylesThemed.action}
                onPress={() =>
                  {
                    void trackWorkActivity('task_skipped', { userId: user?.id });
                    updateTask(task.id, {
                      status: 'archived',
                      archived_at: new Date().toISOString(),
                    });
                  }
                }>
                <Text style={stylesThemed.actionText}>Archive</Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.action, stylesThemed.actionDanger]}
                onPress={async () => {
                  try {
                    await deleteTaskLocalFirst(task.id, user.id);
                    void refreshWidgetSnapshotForUser(user.id, { source: 'tasks_delete' });
                    await fetchTasks();
                  } catch (error) {
                    if (__DEV__) {
                      console.warn('[tasks] delete failed:', error.message ?? error);
                    }
                    setMessage("Saved on this device. Will sync when you're online.");
                  }
                }}>
                <Text style={stylesThemed.actionText}>Delete</Text>
              </Pressable>
            </View>
          </View>
        ))
      )}
      </ScrollView>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(datePickerTask)}
        onRequestClose={() => setDatePickerTaskId(null)}>
        <Pressable style={stylesThemed.modalBackdrop} onPress={() => setDatePickerTaskId(null)}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={stylesThemed.modalKeyboard}
            pointerEvents="box-none">
            <Pressable style={stylesThemed.modalSheet} onPress={(event) => event.stopPropagation()}>
              <ScrollView
                contentContainerStyle={stylesThemed.modalContent}
                keyboardShouldPersistTaps="always"
                showsVerticalScrollIndicator={false}>
                <Text style={stylesThemed.modalTitle}>Pick a date</Text>
                <DateTimePicker
                  value={dateDraftAsDate()}
                  mode="date"
                  display={Platform.OS === 'ios' ? 'inline' : 'calendar'}
                  minimumDate={new Date(`${getTodayDateString()}T00:00:00`)}
                  themeVariant="dark"
                  onChange={(event, selectedDate) => {
                    if (event.type === 'dismissed') return;
                    if (selectedDate) setDateDraft(formatDateInput(selectedDate));
                  }}
                />
                {pickerError ? <Text style={stylesThemed.message}>{pickerError}</Text> : null}
                <TextInput
                  value={dateDraft}
                  onChangeText={(value) =>
                    {
                      setDateDraft(value.replace(/[^0-9-]/g, '').slice(0, 10));
                      setPickerError(null);
                    }
                  }
                  keyboardType="numbers-and-punctuation"
                  style={stylesThemed.input}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor={UI.faint}
                />
                <Pressable
                  style={[stylesThemed.action, stylesThemed.actionPrimary, { marginTop: 12 }]}
                  onPress={() => {
                    const value = String(dateDraft ?? '');
                    if (!isValidDateString(value)) {
                      setPickerError('Use YYYY-MM-DD.');
                      return;
                    }
                    if (isPastDate(value)) {
                      setPickerError('Pick today or a future date.');
                      return;
                    }
                    updateTask(datePickerTask.id, { due_date: normalizeTaskDueDate(value) });
                    setDatePickerTaskId(null);
                  }}>
                  <Text style={stylesThemed.actionText}>Use date</Text>
                </Pressable>
              </ScrollView>
            </Pressable>
          </KeyboardAvoidingView>
        </Pressable>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(timePickerTask)}
        onRequestClose={() => setTimePickerTaskId(null)}>
        <Pressable style={stylesThemed.modalBackdrop} onPress={() => setTimePickerTaskId(null)}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={stylesThemed.modalKeyboard}
            pointerEvents="box-none">
            <Pressable style={stylesThemed.modalSheet} onPress={(event) => event.stopPropagation()}>
              <ScrollView
                contentContainerStyle={stylesThemed.modalContent}
                keyboardShouldPersistTaps="always"
                showsVerticalScrollIndicator={false}>
                <Text style={stylesThemed.modalTitle}>Pick a time</Text>
                <DateTimePicker
                  value={timeDraftAsDate()}
                  mode="time"
                  display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                  is24Hour
                  themeVariant="dark"
                  onChange={(event, selectedDate) => {
                    if (event.type === 'dismissed') return;
                    if (selectedDate) {
                      setTimeDraft(`${String(selectedDate.getHours()).padStart(2, '0')}:${String(
                        selectedDate.getMinutes(),
                      ).padStart(2, '0')}`);
                    }
                  }}
                />
                {pickerError ? <Text style={stylesThemed.message}>{pickerError}</Text> : null}
                <TextInput
                  value={timeDraft}
                  onChangeText={(value) =>
                    {
                      setTimeDraft(formatTimeInput(value));
                      setPickerError(null);
                    }
                  }
                  keyboardType="numbers-and-punctuation"
                  style={stylesThemed.input}
                  placeholder="HH:MM"
                  placeholderTextColor={UI.faint}
                />
                <Pressable
                  style={[stylesThemed.action, stylesThemed.actionPrimary, { marginTop: 12 }]}
                  onPress={() => {
                    const value = String(timeDraft ?? '');
                    if (!isValidTimeString(value)) {
                      setPickerError('Use HH:MM.');
                      return;
                    }
                    if (!timePickerTask?.due_date) {
                      setPickerError('Pick a date before exact time.');
                      return;
                    }
                    if (timePickerTask?.due_date && isPastDateTime(timePickerTask.due_date, value)) {
                      setPickerError('Pick a future time.');
                      return;
                    }
                    updateTask(timePickerTask.id, { due_time: parseTimeInput(value) });
                    setTimePickerTaskId(null);
                  }}>
                  <Text style={stylesThemed.actionText}>Use time</Text>
                </Pressable>
              </ScrollView>
            </Pressable>
          </KeyboardAvoidingView>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}
