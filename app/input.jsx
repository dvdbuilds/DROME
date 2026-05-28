import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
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
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { trackEvent, trackTaskCreated } from '@/utils/analytics';
import {
  analyzeTaskActionability,
  buildActionableReplacement,
} from '@/utils/actionability';
import { trackBehavioralEvent } from '@/utils/behavioralEvents';
import { buildCorrectionFromDraftChange, submitClassificationCorrection } from '@/utils/corrections';
import {
  formatDateInput,
  formatDisplayDate,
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
import { enrichManualTaskInput } from '@/utils/taskInputEnrichment';
import { createTasksFromDrafts } from '@/utils/taskStore';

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
const SCHEDULE_OPTIONS = [
  { label: 'No date', value: 'none' },
  { label: 'Today', value: 'today' },
  { label: 'Tomorrow', value: 'tomorrow' },
  { label: 'Custom', value: 'custom' },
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

function dueDateForSchedule(schedule, customDate) {
  if (schedule === 'none') return null;
  if (schedule === 'today') return getTodayDateString();
  if (schedule === 'tomorrow') return getTomorrowDateString();
  if (schedule === 'custom') return normalizeTaskDueDate(customDate);
  return null;
}

function scheduleLabel(value, customDate) {
  if (value === 'custom') return formatDisplayDate(customDate) ?? 'Custom date';
  return SCHEDULE_OPTIONS.find((item) => item.value === value)?.label ?? 'No date';
}

function validateSchedule({ schedule, customDate, preferredTime, dueTime }) {
  const dueDate = dueDateForSchedule(schedule, customDate);
  if (schedule === 'custom') {
    if (!isValidDateString(customDate)) return { ok: false, message: 'Use YYYY-MM-DD.' };
    if (isPastDate(customDate)) return { ok: false, message: 'Pick today or a future date.' };
  }

  if (preferredTime === 'exact') {
    if (!dueDate) return { ok: false, message: 'Pick a date before exact time.' };
    if (!isValidTimeString(dueTime)) return { ok: false, message: 'Use HH:MM.' };
    if (dueDate && isPastDateTime(dueDate, dueTime)) {
      return { ok: false, message: 'Pick a future time.' };
    }
  }

  return { ok: true, dueDate };
}

export default function TaskInputScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const inputRef = useRef(null);
  const savingRef = useRef(false);
  const { user } = useAuth();

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('focus');
  const [priority, setPriority] = useState('critical');
  const [estimate, setEstimate] = useState(null);
  const [customEstimate, setCustomEstimate] = useState('');
  const [preferredTime, setPreferredTime] = useState('anytime');
  const [dueTime, setDueTime] = useState('');
  const [schedule, setSchedule] = useState('none');
  const [customDate, setCustomDate] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [dateDraft, setDateDraft] = useState('');
  const [timeDraft, setTimeDraft] = useState('');
  const [pickerError, setPickerError] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [pendingActionability, setPendingActionability] = useState(null);
  const [actionableStep, setActionableStep] = useState('');
  const [actionabilityError, setActionabilityError] = useState(null);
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
    setSchedule('none');
    setCustomDate('');
    inputRef.current?.focus();
  }

  function openDatePicker() {
    setDateDraft(customDate || getTodayDateString());
    setPickerError(null);
    setShowDatePicker(true);
  }

  function openTimePicker() {
    setTimeDraft(dueTime || '09:00');
    setPickerError(null);
    setShowTimePicker(true);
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

  function addDraftToList(draft) {
    setDrafts((items) => [...items, draft]);
    resetForm();
  }

  function onAddDraft() {
    const taskTitle = title.trim();

    if (!taskTitle) {
      setMessage('Add a task title first.');
      inputRef.current?.focus();
      return;
    }

    if (__DEV__) console.log('[task-input] enrichment start', { textLength: taskTitle.length });
    const enriched = enrichManualTaskInput(taskTitle);
    if (__DEV__) console.log('[task-input] enrichment result', {
      hasData: Boolean(enriched),
      preferredTime: enriched?.preferred_time ?? null,
      category: enriched?.category ?? null,
      errorType: null,
    });
    const effectiveCategory = category === 'focus' && enriched?.category ? enriched.category : category;
    const effectivePriority = priority;
    const effectiveDifficulty = priorityMeta.difficulty;
    const enrichedEstimateOption = ESTIMATES.find((item) => item.minutes === enriched?.estimated_minutes)?.value ?? null;
    const effectiveEstimate = estimate ?? enrichedEstimateOption;
    const effectiveEstimatedMinutes =
      estimateToMinutes(estimate, customEstimate) ?? enriched?.estimated_minutes ?? null;
    const effectivePreferredTime =
      preferredTime === 'anytime' && enriched?.preferred_time ? enriched.preferred_time : preferredTime;

    const scheduleValidation = validateSchedule({
      schedule,
      customDate,
      preferredTime: effectivePreferredTime,
      dueTime,
    });
    if (!scheduleValidation.ok) {
      setMessage(scheduleValidation.message);
      return;
    }

    const draft = {
      id: createDraftId(),
      title: taskTitle,
      category: effectiveCategory,
      priority: effectivePriority,
      difficulty: effectiveDifficulty,
      estimate: effectiveEstimate,
      estimated_minutes: effectiveEstimatedMinutes,
      preferred_time: effectivePreferredTime === 'exact' ? 'anytime' : effectivePreferredTime || 'anytime',
      original_category: enriched?.category ?? null,
      original_preferred_time: enriched?.preferred_time ?? null,
      due_time: effectivePreferredTime === 'exact' ? parseTimeInput(dueTime) : null,
      due_date: scheduleValidation.dueDate,
      schedule,
      customDate,
      original_text: null,
    };
    const actionability = analyzeTaskActionability(taskTitle);
    if (!actionability.isActionable) {
      setPendingActionability({ draft, actionability });
      setActionableStep('');
      setActionabilityError(null);
      trackEvent('task_actionability_flagged', {
        reason: actionability.reason,
        source: 'manual_input',
        category: effectiveCategory,
      });
      return;
    }

    setMessage(null);
    addDraftToList({ ...draft, is_actionable: true, non_actionable_reason: null });
  }

  function saveClarifiedStep() {
    const step = actionableStep.trim();
    if (!step || !pendingActionability) {
      setActionabilityError('Add one small action first.');
      return;
    }
    const replacement = buildActionableReplacement(pendingActionability.draft.title, step);
    addDraftToList({
      ...pendingActionability.draft,
      title: replacement.title,
      original_text: replacement.original_text,
      is_actionable: true,
      non_actionable_reason: pendingActionability.actionability.reason,
    });
    trackEvent('task_actionability_replaced', {
      reason: pendingActionability.actionability.reason,
      source: 'manual_input',
      category: pendingActionability.draft.category,
    });
    setPendingActionability(null);
    setActionableStep('');
    setActionabilityError(null);
    setMessage(null);
  }

  function saveOriginalAnyway() {
    if (!pendingActionability) return;
    addDraftToList({
      ...pendingActionability.draft,
      is_actionable: false,
      non_actionable_reason: pendingActionability.actionability.reason,
      original_text: pendingActionability.draft.title.slice(0, 160),
    });
    trackEvent('task_actionability_saved_original', {
      reason: pendingActionability.actionability.reason,
      source: 'manual_input',
      category: pendingActionability.draft.category,
    });
    setPendingActionability(null);
    setActionableStep('');
    setActionabilityError(null);
    setMessage(null);
  }

  function closeActionabilityPrompt() {
    setPendingActionability(null);
    setActionableStep('');
    setActionabilityError(null);
  }

  function updateDraftTitle(id, nextTitle) {
    const actionability = analyzeTaskActionability(nextTitle);
    setDrafts((items) =>
      items.map((item) =>
        item.id === id
          ? {
              ...item,
              title: nextTitle,
              is_actionable: actionability.isActionable,
              non_actionable_reason: actionability.reason,
              original_text:
                actionability.isActionable
                  ? item.original_text ?? null
                  : item.original_text ?? nextTitle.slice(0, 160),
            }
          : item,
      ),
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
    if (isSaving || savingRef.current) {
      if (__DEV__) console.log('[task-create] duplicate submit blocked');
      return;
    }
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

    savingRef.current = true;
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
      due_date: draft.due_date ?? null,
      source: 'manual_input',
      status: 'active',
      is_actionable: draft.is_actionable !== false,
      non_actionable_reason: draft.non_actionable_reason ?? null,
      original_text: draft.original_text ?? null,
    }));

    try {
      await createTasksFromDrafts(rows, { userId: user.id, source: 'manual_input' });
      validDrafts.forEach((draft) => {
        const correction = buildCorrectionFromDraftChange({
          source: 'manual_input',
          originalDraft: draft,
          updatedDraft: draft,
        });
        if (correction) {
          void submitClassificationCorrection(correction);
        }
      });
      rows.forEach((task) => trackTaskCreated(user.id, task));
      rows.forEach((task) => {
        void trackBehavioralEvent('task_created', {
          userId: user.id,
          task_id: task.id,
          task_category: task.category,
          difficulty_level: task.difficulty,
          source: 'manual_input',
          metadata: {
            has_due_date: Boolean(task.due_date),
            has_estimated_minutes: Boolean(task.estimated_minutes),
            is_actionable: task.is_actionable !== false,
          },
        });
      });
      savingRef.current = false;
      setIsSaving(false);
      router.replace('/(app)');
    } catch (error) {
      savingRef.current = false;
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
        rowLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '600',
          color: UI.text,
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
        modalBackdrop: {
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: 'rgba(0, 0, 0, 0.56)',
        },
        modalSheet: {
          padding: 18,
          paddingBottom: Math.max(insets.bottom, 16) + 18,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          backgroundColor: 'rgba(18, 23, 33, 0.97)',
          borderWidth: 1,
          borderColor: UI.border,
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
        premiumActions: {
          flexDirection: 'row',
          gap: 10,
          marginTop: 12,
        },
        modalOption: {
          minWidth: '30%',
          minHeight: 40,
          borderRadius: 12,
          paddingHorizontal: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        modalOptionActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.28)',
          borderColor: UI.borderBlue,
        },
        modalOptionText: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
        },
        modalOptionTextActive: {
          color: UI.text,
          fontWeight: '600',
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
        modalBody: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
          marginBottom: 12,
        },
        originalBox: {
          borderRadius: 14,
          padding: 12,
          marginBottom: 12,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        originalLabel: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          fontWeight: '700',
          color: UI.faint,
          marginBottom: 5,
        },
        originalText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.text,
        },
        modalInput: {
          minHeight: 82,
          borderRadius: 14,
          paddingHorizontal: 12,
          paddingVertical: 11,
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 20,
          color: UI.text,
          textAlignVertical: 'top',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
          marginBottom: 12,
        },
        modalActionRow: {
          flexDirection: 'row',
          gap: 10,
          marginBottom: 10,
        },
        secondaryAction: {
          flex: 1,
          minHeight: 48,
          borderRadius: 24,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryActionText: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          fontWeight: '700',
          color: UI.text,
        },
        subtleAction: {
          minHeight: 42,
          alignItems: 'center',
          justifyContent: 'center',
        },
        subtleActionText: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          fontWeight: '700',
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
                  onPress={() => {
                    setPreferredTime(item.value);
                    if (item.value === 'exact') {
                      openTimePicker();
                    } else {
                      setDueTime('');
                    }
                  }}>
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
              onFocus={openTimePicker}
              onChangeText={(value) => setDueTime(formatTimeInput(value))}
              keyboardType="numbers-and-punctuation"
              style={stylesThemed.compactInput}
              placeholder="HH:MM"
              placeholderTextColor={UI.faint}
            />
          ) : null}
        </View>

        <View style={stylesThemed.glassPanel}>
          <View style={stylesThemed.panelHeader}>
            <Text style={stylesThemed.panelLabel}>Add to schedule</Text>
            <Text style={stylesThemed.optional}>Optional</Text>
          </View>
          <View style={stylesThemed.segmentRow}>
            {SCHEDULE_OPTIONS.map((item) => {
              const active = schedule === item.value;
              return (
                <Pressable
                  key={item.value}
                  style={[stylesThemed.segment, active && stylesThemed.segmentActive]}
                  onPress={() => {
                    setSchedule(item.value);
                    if (item.value === 'none') {
                      setDueTime('');
                      if (preferredTime === 'exact') {
                        setPreferredTime('anytime');
                      }
                    }
                    if (item.value === 'custom') {
                      openDatePicker();
                    }
                  }}>
                  <Text style={[stylesThemed.segmentText, active && stylesThemed.segmentTextActive]}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {schedule === 'custom' ? (
            <TextInput
              value={customDate}
              onFocus={openDatePicker}
              onChangeText={(value) => setCustomDate(formatDateInput(value) || value.replace(/[^0-9-]/g, '').slice(0, 10))}
              keyboardType="numbers-and-punctuation"
              style={stylesThemed.compactInput}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={UI.faint}
            />
          ) : null}
        </View>

        <Pressable
          accessibilityLabel="Brain dump instead"
          style={stylesThemed.brainDumpLink}
          onPress={() => router.push('/brain-dump')}>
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
                    scheduleLabel(draft.schedule, draft.customDate),
                    draft.is_actionable === false ? 'Needs next step' : null,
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
      <Modal
        animationType="fade"
        transparent
        visible={Boolean(pendingActionability)}
        onRequestClose={closeActionabilityPrompt}>
        <View style={stylesThemed.modalBackdrop}>
          <Pressable style={stylesThemed.modalSheet} onPress={(event) => event.stopPropagation()}>
            <Text style={stylesThemed.modalTitle}>Make it actionable</Text>
            <Text style={stylesThemed.modalBody}>
              {pendingActionability?.actionability?.prompt ?? "What's the next small action?"}
            </Text>
            <View style={stylesThemed.originalBox}>
              <Text style={stylesThemed.originalLabel}>Original:</Text>
              <Text style={stylesThemed.originalText}>{pendingActionability?.draft?.title ?? ''}</Text>
            </View>
            <TextInput
              value={actionableStep}
              onChangeText={(value) => {
                setActionableStep(value);
                setActionabilityError(null);
              }}
              placeholder="One small action..."
              placeholderTextColor={UI.faint}
              multiline
              autoFocus
              style={stylesThemed.modalInput}
            />
            {actionabilityError ? <Text style={stylesThemed.message}>{actionabilityError}</Text> : null}
            <Pressable style={stylesThemed.cta} onPress={saveClarifiedStep}>
              <Text style={stylesThemed.ctaText}>Save this step</Text>
            </Pressable>
            <View style={stylesThemed.modalActionRow}>
              <Pressable style={stylesThemed.secondaryAction} onPress={saveOriginalAnyway}>
                <Text style={stylesThemed.secondaryActionText}>Save original anyway</Text>
              </Pressable>
              <Pressable
                style={stylesThemed.secondaryAction}
                onPress={closeActionabilityPrompt}>
                <Text style={stylesThemed.secondaryActionText}>Cancel</Text>
              </Pressable>
            </View>
          </Pressable>
        </View>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={showDatePicker}
        onRequestClose={() => setShowDatePicker(false)}>
        <Pressable style={stylesThemed.modalBackdrop} onPress={() => setShowDatePicker(false)}>
          <Pressable style={stylesThemed.modalSheet} onPress={(event) => event.stopPropagation()}>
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
              onChangeText={(value) => {
                setDateDraft(value.replace(/[^0-9-]/g, '').slice(0, 10));
                setPickerError(null);
              }}
              keyboardType="numbers-and-punctuation"
              style={stylesThemed.compactInput}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={UI.faint}
            />
            <Pressable
              style={[stylesThemed.cta, { marginTop: 14 }]}
              onPress={() => {
                const validation = validateSchedule({
                  schedule: 'custom',
                  customDate: dateDraft,
                  preferredTime,
                  dueTime,
                });
                if (!validation.ok) {
                  setPickerError(validation.message);
                  return;
                }
                setCustomDate(dateDraft);
                setSchedule('custom');
                setMessage(null);
                setPickerError(null);
                setShowDatePicker(false);
              }}>
              <Text style={stylesThemed.ctaText}>Use date</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={showTimePicker}
        onRequestClose={() => setShowTimePicker(false)}>
        <Pressable style={stylesThemed.modalBackdrop} onPress={() => setShowTimePicker(false)}>
          <Pressable style={stylesThemed.modalSheet} onPress={(event) => event.stopPropagation()}>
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
                  const next = `${String(selectedDate.getHours()).padStart(2, '0')}:${String(
                    selectedDate.getMinutes(),
                  ).padStart(2, '0')}`;
                  setTimeDraft(next);
                }
              }}
            />
            {pickerError ? <Text style={stylesThemed.message}>{pickerError}</Text> : null}
            <TextInput
              value={timeDraft}
              onChangeText={(value) => {
                setTimeDraft(formatTimeInput(value));
                setPickerError(null);
              }}
              keyboardType="numbers-and-punctuation"
              style={stylesThemed.compactInput}
              placeholder="HH:MM"
              placeholderTextColor={UI.faint}
            />
            <Pressable
              style={[stylesThemed.cta, { marginTop: 14 }]}
              onPress={() => {
                const validation = validateSchedule({
                  schedule,
                  customDate,
                  preferredTime: 'exact',
                  dueTime: timeDraft,
                });
                if (!validation.ok) {
                  setPickerError(validation.message);
                  return;
                }
                setPreferredTime('exact');
                setDueTime(timeDraft);
                setMessage(null);
                setPickerError(null);
                setShowTimePicker(false);
              }}>
              <Text style={stylesThemed.ctaText}>Use time</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}
