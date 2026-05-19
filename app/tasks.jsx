import { Feather } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { trackTaskCompleted } from '@/utils/analytics';
import {
  deleteTask as deleteTaskLocalFirst,
  getActiveQueue,
  updateTask as updateTaskLocalFirst,
} from '@/utils/taskManager';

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

export default function TasksScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();

  const [tasks, setTasks] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState(null);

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
      await updateTaskLocalFirst(taskId, user.id, patch);
      await fetchTasks();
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
          paddingBottom: Math.max(insets.bottom, 16) + 24,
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
      }),
    [insets],
  );

  return (
    <ScrollView
      style={stylesThemed.root}
      contentContainerStyle={stylesThemed.scroll}
      keyboardShouldPersistTaps="handled"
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
          <View key={task.id} style={stylesThemed.card}>
            <View style={stylesThemed.top}>
              <TextInput
                value={task.title}
                onChangeText={(title) => updateLocalTask(task.id, { title })}
                onEndEditing={() => updateTask(task.id, { title: task.title.trim() })}
                style={stylesThemed.input}
              />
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
                    due_time: value.replace(/[^0-9:]/g, '').slice(0, 5),
                    preferred_time: 'exact',
                  })
                }
                onEndEditing={() =>
                  updateTask(task.id, {
                    due_time: task.due_time || null,
                    preferred_time: task.due_time ? 'exact' : 'anytime',
                  })
                }
                keyboardType="numbers-and-punctuation"
                style={[stylesThemed.input, { flexBasis: 96, flexGrow: 0 }]}
                placeholder="HH:MM"
                placeholderTextColor={UI.faint}
              />
            </View>

            <View style={stylesThemed.actions}>
              <Pressable
                style={[stylesThemed.action, stylesThemed.actionPrimary]}
                onPress={async () => {
                  await updateTask(task.id, {
                    status: 'completed',
                    completed_at: new Date().toISOString(),
                  });
                  trackTaskCompleted(user?.id, task, {});
                }}>
                <Text style={stylesThemed.actionText}>Complete</Text>
              </Pressable>
              <Pressable
                style={stylesThemed.action}
                onPress={() =>
                  updateTask(task.id, {
                    status: 'archived',
                    archived_at: new Date().toISOString(),
                  })
                }>
                <Text style={stylesThemed.actionText}>Archive</Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.action, stylesThemed.actionDanger]}
                onPress={async () => {
                  try {
                    await deleteTaskLocalFirst(task.id, user.id);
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
  );
}
