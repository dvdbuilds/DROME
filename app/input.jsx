import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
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
import { trackTaskCreated } from '@/utils/analytics';
import { createTasks } from '@/utils/taskManager';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.45)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.56)',
  faint: 'rgba(244, 247, 255, 0.36)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

const CATEGORIES = [
  { label: 'Focus', value: 'focus', icon: 'target' },
  { label: 'Routine', value: 'routine', icon: 'refresh-cw' },
  { label: 'Learning', value: 'learning', icon: 'book-open' },
  { label: 'Health', value: 'health', icon: 'heart' },
  { label: 'Personal', value: 'personal', icon: 'message-circle' },
];

const PRIORITIES = [
  { label: 'Low', value: 'kinda', difficulty: '1' },
  { label: 'Medium', value: 'a_lot', difficulty: '3' },
  { label: 'High', value: 'critical', difficulty: '5' },
];

const ESTIMATES = [
  { label: '5 min', value: '5', minutes: 5 },
  { label: '15 min', value: '15', minutes: 15 },
  { label: '30 min', value: '30', minutes: 30 },
  { label: '1 hour', value: '60', minutes: 60 },
  { label: 'Custom', value: 'custom' },
];
const TIME_OPTIONS = [
  { label: 'Anytime', value: 'anytime' },
  { label: 'Morning', value: 'morning' },
  { label: 'Afternoon', value: 'afternoon' },
  { label: 'Evening', value: 'evening' },
  { label: 'Night', value: 'night' },
  { label: 'Exact time', value: 'exact' },
];

function estimateToMinutes(estimate, customEstimate) {
  if (!estimate) {
    return null;
  }
  if (estimate === 'custom') {
    const custom = Number(customEstimate);
    return Number.isFinite(custom) && custom > 0 ? Math.round(custom) : null;
  }
  const selected = ESTIMATES.find((item) => item.value === estimate);
  return selected?.minutes ?? null;
}

function createDraftId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function todayDueDate() {
  const date = new Date();
  date.setHours(23, 59, 59, 999);
  return date.toISOString();
}

export default function TaskInputScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const inputRef = useRef(null);
  const { user } = useAuth();

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('focus');
  const [priority, setPriority] = useState('critical');
  const [estimate, setEstimate] = useState(null);
  const [customEstimate, setCustomEstimate] = useState('');
  const [preferredTime, setPreferredTime] = useState('anytime');
  const [dueTime, setDueTime] = useState('');
  const [schedule] = useState('Today');
  const [drafts, setDrafts] = useState([]);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const priorityMeta = useMemo(
    () => PRIORITIES.find((item) => item.value === priority) ?? PRIORITIES[1],
    [priority],
  );

  function resetForm() {
    setTitle('');
    setCategory('focus');
    setPriority('critical');
    setEstimate(null);
    setCustomEstimate('');
    setPreferredTime('anytime');
    setDueTime('');
    inputRef.current?.focus();
  }

  function onAddDraft() {
    const taskTitle = title.trim();

    if (!taskTitle) {
      setMessage('Add a task title first.');
      inputRef.current?.focus();
      return;
    }

    setMessage(null);
    setDrafts((items) => [
      ...items,
      {
        id: createDraftId(),
        title: taskTitle,
        category,
        priority,
        difficulty: priorityMeta.difficulty,
        estimate,
        estimated_minutes: estimateToMinutes(estimate, customEstimate),
        preferred_time: preferredTime || 'anytime',
        due_time: preferredTime === 'exact' && dueTime.trim() ? dueTime.trim() : null,
        schedule,
      },
    ]);
    resetForm();
  }

  function updateDraftTitle(id, nextTitle) {
    setDrafts((items) =>
      items.map((item) => (item.id === id ? { ...item, title: nextTitle } : item)),
    );
  }

  function removeDraft(id) {
    setDrafts((items) => items.filter((item) => item.id !== id));
  }

  function moveDraft(id, direction) {
    setDrafts((items) => {
      const index = items.findIndex((item) => item.id === id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= items.length) {
        return items;
      }

      const next = [...items];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      return next;
    });
  }

  async function onSaveDrafts() {
    if (!user?.id) {
      setMessage('Sign in again to add tasks.');
      return;
    }

    const validDrafts = drafts
      .map((draft) => ({ ...draft, title: draft.title.trim() }))
      .filter((draft) => draft.title.length > 0);

    if (validDrafts.length === 0) {
      setMessage('Add at least one task first.');
      inputRef.current?.focus();
      return;
    }

    setIsSaving(true);
    setMessage(null);

    const rows = validDrafts.map((draft) => ({
      title: draft.title,
      category: draft.category,
      importance: draft.priority,
      difficulty: draft.difficulty,
      type: draft.estimated_minutes ? `estimate_${draft.estimated_minutes}` : null,
      estimated_minutes: draft.estimated_minutes ?? null,
      preferred_time: draft.preferred_time ?? 'anytime',
      due_time: draft.due_time ?? null,
      source: 'manual_input',
      status: 'active',
      due_date: draft.schedule === 'Today' ? todayDueDate() : null,
      is_actionable: true,
    }));

    try {
      await createTasks(user.id, rows);
      rows.forEach((task) => trackTaskCreated(user.id, task));
      setIsSaving(false);
      router.replace('/(app)');
    } catch (error) {
      setIsSaving(false);
      if (__DEV__) {
        console.warn('[input] add tasks failed:', error.message ?? error);
      }
      setMessage('Could not save on this device. Try again.');
    }
  }

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
          paddingTop: insets.top,
        },
        keyboard: {
          flex: 1,
        },
        scroll: {
          flexGrow: 1,
          paddingHorizontal: 16,
          paddingBottom: Math.max(insets.bottom, 12) + 18,
        },
        topBar: {
          height: 50,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 8,
        },
        closeButton: {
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
        inputCard: {
          minHeight: 154,
          borderRadius: 16,
          paddingHorizontal: 18,
          paddingVertical: 16,
          marginBottom: 14,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        input: {
          flex: 1,
          minHeight: 118,
          fontFamily: TYPE.sans,
          fontSize: 20,
          lineHeight: 29,
          fontWeight: '400',
          color: UI.text,
          padding: 0,
          textAlignVertical: 'top',
        },
        categoryRow: {
          flexDirection: 'row',
          gap: 8,
          marginBottom: 14,
        },
        categoryButton: {
          flex: 1,
          minHeight: 54,
          borderRadius: 11,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        categoryActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.22)',
          borderColor: UI.borderBlue,
          shadowColor: UI.blue,
          shadowOpacity: 0.35,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 0 },
        },
        categoryText: {
          fontFamily: TYPE.sans,
          fontSize: 8,
          fontWeight: '400',
          color: UI.muted,
        },
        categoryTextActive: {
          color: UI.text,
        },
        glassPanel: {
          borderRadius: 14,
          padding: 12,
          marginBottom: 12,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        panelHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 10,
        },
        panelLabel: {
          fontFamily: TYPE.medium,
          fontSize: 9,
          fontWeight: '600',
          color: UI.text,
        },
        optional: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          color: UI.faint,
        },
        segmentRow: {
          flexDirection: 'row',
          gap: 5,
        },
        segment: {
          flex: 1,
          minHeight: 34,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
        },
        segmentActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.42)',
          shadowColor: UI.blue,
          shadowOpacity: 0.36,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 0 },
        },
        segmentText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
        },
        segmentTextActive: {
          color: UI.text,
          fontWeight: '500',
        },
        compactInput: {
          height: 40,
          borderRadius: 12,
          paddingHorizontal: 12,
          marginTop: 10,
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.text,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        scheduleRow: {
          minHeight: 48,
          borderRadius: 14,
          paddingHorizontal: 14,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 12,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        rowLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          color: UI.text,
        },
        rowValueWrap: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
        },
        rowValue: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
        },
        brainDumpLink: {
          alignSelf: 'flex-end',
          width: 50,
          height: 50,
          borderRadius: 25,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 12,
          backgroundColor: 'rgba(8, 12, 20, 0.94)',
          borderWidth: 1,
          borderColor: UI.borderBlue,
          shadowColor: UI.blue,
          shadowOpacity: 0.32,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 0 },
        },
        draftHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 8,
          marginBottom: 10,
        },
        draftCount: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          fontWeight: '600',
          color: UI.text,
        },
        draftHint: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
        },
        draftCard: {
          borderRadius: 14,
          padding: 12,
          marginBottom: 10,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        draftTop: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          marginBottom: 8,
        },
        draftInput: {
          flex: 1,
          minHeight: 34,
          borderRadius: 10,
          paddingHorizontal: 10,
          paddingVertical: 7,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.text,
        },
        iconMini: {
          width: 30,
          height: 30,
          borderRadius: 15,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        draftMeta: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
        },
        draftPill: {
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 8,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        draftPillText: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          color: UI.muted,
        },
        message: {
          minHeight: 18,
          textAlign: 'center',
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
          marginBottom: 8,
        },
        cta: {
          height: 56,
          borderRadius: 28,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: UI.cta,
          marginBottom: 12,
        },
        ctaDisabled: {
          opacity: 0.52,
        },
        ctaContent: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        },
        ctaText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: '#07111E',
        },
      }),
    [insets],
  );

  const canAddDraft = title.trim().length > 0 && !isSaving;
  const canSaveDrafts = drafts.length > 0 && !isSaving;

  return (
    <KeyboardAvoidingView
      style={stylesThemed.keyboard}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={stylesThemed.root}
        contentContainerStyle={stylesThemed.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={stylesThemed.topBar}>
          <Pressable hitSlop={12} style={stylesThemed.closeButton} onPress={() => router.back()}>
            <Feather name="x" size={17} color={UI.text} />
          </Pressable>
          <Text style={stylesThemed.title}>Add New Task</Text>
        </View>

        <View style={stylesThemed.inputCard}>
          <TextInput
            ref={inputRef}
            value={title}
            onChangeText={setTitle}
            placeholder="What do you want to get done?"
            placeholderTextColor="rgba(244, 247, 255, 0.32)"
            autoFocus
            multiline
            returnKeyType="done"
            style={stylesThemed.input}
          />
        </View>

        <View style={stylesThemed.categoryRow}>
          {CATEGORIES.map((item) => {
            const active = category === item.value;
            return (
              <Pressable
                key={item.value}
                style={[stylesThemed.categoryButton, active && stylesThemed.categoryActive]}
                onPress={() => setCategory(item.value)}>
                <Feather name={item.icon} size={15} color={active ? UI.text : UI.muted} />
                <Text style={[stylesThemed.categoryText, active && stylesThemed.categoryTextActive]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={stylesThemed.glassPanel}>
          <View style={stylesThemed.panelHeader}>
            <Text style={stylesThemed.panelLabel}>Priority</Text>
          </View>
          <View style={stylesThemed.segmentRow}>
            {PRIORITIES.map((item) => {
              const active = priority === item.value;
              return (
                <Pressable
                  key={item.value}
                  style={[stylesThemed.segment, active && stylesThemed.segmentActive]}
                  onPress={() => setPriority(item.value)}>
                  <Text style={[stylesThemed.segmentText, active && stylesThemed.segmentTextActive]}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={stylesThemed.glassPanel}>
          <View style={stylesThemed.panelHeader}>
            <Text style={stylesThemed.panelLabel}>Time Estimate</Text>
            <Text style={stylesThemed.optional}>Optional</Text>
          </View>
          <View style={stylesThemed.segmentRow}>
            {ESTIMATES.map((item) => {
              const active = estimate === item.value;
              return (
                <Pressable
                  key={item.value}
                  style={[stylesThemed.segment, active && stylesThemed.segmentActive]}
                  onPress={() => setEstimate((current) => (current === item.value ? null : item.value))}>
                  <Text style={[stylesThemed.segmentText, active && stylesThemed.segmentTextActive]}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {estimate === 'custom' ? (
            <TextInput
              value={customEstimate}
              onChangeText={(value) => setCustomEstimate(value.replace(/[^0-9]/g, ''))}
              keyboardType="number-pad"
              style={stylesThemed.compactInput}
              placeholder="Minutes"
              placeholderTextColor={UI.faint}
            />
          ) : null}
        </View>

        <View style={stylesThemed.glassPanel}>
          <View style={stylesThemed.panelHeader}>
            <Text style={stylesThemed.panelLabel}>Timing</Text>
            <Text style={stylesThemed.optional}>Optional</Text>
          </View>
          <View style={stylesThemed.segmentRow}>
            {TIME_OPTIONS.map((item) => {
              const active = preferredTime === item.value;
              return (
                <Pressable
                  key={item.value}
                  style={[stylesThemed.segment, active && stylesThemed.segmentActive]}
                  onPress={() => setPreferredTime(item.value)}>
                  <Text style={[stylesThemed.segmentText, active && stylesThemed.segmentTextActive]}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {preferredTime === 'exact' ? (
            <TextInput
              value={dueTime}
              onChangeText={(value) => setDueTime(value.replace(/[^0-9:]/g, '').slice(0, 5))}
              keyboardType="numbers-and-punctuation"
              style={stylesThemed.compactInput}
              placeholder="HH:MM"
              placeholderTextColor={UI.faint}
            />
          ) : null}
        </View>

        <Pressable style={stylesThemed.scheduleRow}>
          <Text style={stylesThemed.rowLabel}>Add to schedule</Text>
          <View style={stylesThemed.rowValueWrap}>
            <Text style={stylesThemed.rowValue}>{schedule}</Text>
            <Feather name="chevron-right" size={14} color={UI.muted} />
          </View>
        </Pressable>

        <Pressable
          accessibilityLabel="Brain dump instead"
          style={stylesThemed.brainDumpLink}
          onPress={() => router.push('/(app)/brain-dump')}>
          <MaterialCommunityIcons name="brain" size={24} color={UI.blue2} />
        </Pressable>

        <Text style={stylesThemed.message}>{message ?? ' '}</Text>

        <Pressable
          style={[stylesThemed.cta, !canAddDraft && stylesThemed.ctaDisabled]}
          onPress={onAddDraft}
          disabled={!canAddDraft}>
          <View style={stylesThemed.ctaContent}>
            <Text style={stylesThemed.ctaText}>Add Task</Text>
            <Feather name="plus-circle" size={16} color="#07111E" />
          </View>
        </Pressable>

        {drafts.length > 0 ? (
          <>
            <View style={stylesThemed.draftHeader}>
              <Text style={stylesThemed.draftCount}>
                {drafts.length} {drafts.length === 1 ? 'task' : 'tasks'} ready
              </Text>
              <Text style={stylesThemed.draftHint}>Edit before saving</Text>
            </View>

            {drafts.map((draft, index) => (
              <View key={draft.id} style={stylesThemed.draftCard}>
                <View style={stylesThemed.draftTop}>
                  <TextInput
                    value={draft.title}
                    onChangeText={(nextTitle) => updateDraftTitle(draft.id, nextTitle)}
                    placeholder="Task title"
                    placeholderTextColor="rgba(244, 247, 255, 0.32)"
                    style={stylesThemed.draftInput}
                  />
                  <Pressable
                    style={stylesThemed.iconMini}
                    disabled={index === 0}
                    onPress={() => moveDraft(draft.id, -1)}>
                    <Feather name="arrow-up" size={13} color={index === 0 ? UI.faint : UI.muted} />
                  </Pressable>
                  <Pressable
                    style={stylesThemed.iconMini}
                    disabled={index === drafts.length - 1}
                    onPress={() => moveDraft(draft.id, 1)}>
                    <Feather
                      name="arrow-down"
                      size={13}
                      color={index === drafts.length - 1 ? UI.faint : UI.muted}
                    />
                  </Pressable>
                  <Pressable style={stylesThemed.iconMini} onPress={() => removeDraft(draft.id)}>
                    <Feather name="x" size={14} color={UI.muted} />
                  </Pressable>
                </View>
                <View style={stylesThemed.draftMeta}>
                  {[
                    draft.category,
                    draft.priority,
                    draft.estimated_minutes ? `${draft.estimated_minutes} min` : null,
                    draft.due_time ?? draft.preferred_time,
                    draft.schedule,
                  ].filter(Boolean).map((item) => (
                    <View key={item} style={stylesThemed.draftPill}>
                      <Text style={stylesThemed.draftPillText}>{item}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ))}

            <Pressable
              style={[stylesThemed.cta, !canSaveDrafts && stylesThemed.ctaDisabled]}
              onPress={onSaveDrafts}
              disabled={!canSaveDrafts}>
              <View style={stylesThemed.ctaContent}>
                {isSaving ? (
                  <ActivityIndicator color="#07111E" />
                ) : (
                  <>
                    <Text style={stylesThemed.ctaText}>
                      Add {drafts.length} {drafts.length === 1 ? 'task' : 'tasks'} to DROME
                    </Text>
                    <Feather name="check-circle" size={16} color="#07111E" />
                  </>
                )}
              </View>
            </Pressable>
          </>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
