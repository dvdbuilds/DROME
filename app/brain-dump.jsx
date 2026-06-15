import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import NetInfo from '@react-native-community/netinfo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  InteractionManager,
  Linking,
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
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';

import CoachMarkTour from '@/components/CoachMarkTour';
import VoiceInputSheet from '@/components/VoiceInputSheet';
import { useAuth } from '@/utils/AuthContext';
import { analyzeTaskActionability } from '@/utils/actionability';
import { trackEvent, trackFeatureOpened } from '@/utils/analytics';
import { trackBehavioralEvent } from '@/utils/behavioralEvents';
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
import { buildCorrectionFromDraftChange, submitClassificationCorrection } from '@/utils/corrections';
import {
  analyzeAttachmentForTasks,
  getFileSizeBucket,
  mapAttachmentResultToReviewDrafts,
  pickFile,
  pickImageFromCamera,
  pickImageFromGallery,
  validateAttachment,
} from '@/utils/attachmentDump';
import { routeNaturalInput } from '@/utils/naturalInputRouter';
import {
  createOfflineTaskDrafts,
  getOfflineBrainDumpEmptyMessage,
  getOfflineBrainDumpMessage,
} from '@/utils/offlineFallbacks';
import { getRhythms } from '@/utils/rhythmManager';
import { createRhythmFromDraft } from '@/utils/rhythmStore';
import { isPremium } from '@/utils/subscription';
import { getActiveQueue } from '@/utils/taskManager';
import { createTaskFromDraft } from '@/utils/taskStore';
import { trackWorkActivity } from '@/utils/workPeriods';
import {
  clearPendingExternalIntake,
  getPendingExternalIntake,
  markPendingExternalIntakeHandled,
  setPendingExternalIntake,
} from '@/utils/intakeRouter';
import {
  normalizeQuickCapturePayload,
  setPendingQuickCapturePayload,
} from '@/utils/quickCapture';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.42)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

const MAX_DUMP_LENGTH = 2500;
const CATEGORIES = ['focus', 'routine', 'learning', 'health', 'personal'];
const IMPORTANCE = [
  { label: 'Low', value: 'kinda', difficulty: '1' },
  { label: 'Medium', value: 'a_lot', difficulty: '3' },
  { label: 'High', value: 'critical', difficulty: '5' },
];
const RHYTHM_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly', 'custom'];
const RHYTHM_STYLES = [
  { label: 'Flexible', value: 'flexible' },
  { label: 'Fixed', value: 'fixed' },
];
const RHYTHM_TIMES = ['anytime', 'morning', 'afternoon', 'evening', 'night'];
const WEEKDAYS = [
  { label: 'Sun', value: 0 },
  { label: 'Mon', value: 1 },
  { label: 'Tue', value: 2 },
  { label: 'Wed', value: 3 },
  { label: 'Thu', value: 4 },
  { label: 'Fri', value: 5 },
  { label: 'Sat', value: 6 },
];
const DURATION_OPTIONS = [
  { label: '5 min', value: 5 },
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '1 hour', value: 60 },
  { label: 'Custom', value: 'custom' },
];
const TASK_DATE_OPTIONS = [
  { label: 'No date', value: null },
  { label: 'Today', value: getTodayDateString() },
  { label: 'Tomorrow', value: getTomorrowDateString() },
  { label: 'Custom', value: 'custom' },
];

const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const SIMPLE_ACTION_WORDS = new Set([
  'prepare',
  'make',
  'cook',
  'clean',
  'wash',
  'call',
  'email',
  'text',
  'buy',
  'get',
  'study',
  'revise',
  'read',
  'write',
  'finish',
  'complete',
  'submit',
  'send',
  'go',
  'workout',
  'exercise',
  'journal',
  'pray',
  'plan',
  'design',
  'build',
  'edit',
  'record',
  'post',
]);
const ONE_WORD_TASKS = new Set(['workout', 'exercise', 'journal', 'pray', 'read', 'study']);
const VAGUE_FALLBACK_PHRASES = new Set([
  'stuff',
  'things',
  'life',
  'school',
  'work',
  'everything',
  'idk',
  'help',
  'productivity',
]);
let fallbackSmokeLogged = false;

function extractFallbackRawText(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const extracted = value.text ?? value.originalText ?? value.rawText ?? '';
    if (__DEV__) {
      console.warn('[brain-dump-direct-fallback] received object input', {
        keys: Object.keys(value || {}),
        extractedTextLength: String(extracted ?? '').length,
      });
    }
    return typeof extracted === 'string' ? extracted : '';
  }
  return '';
}

function normalizeFallbackText(value) {
  const raw = extractFallbackRawText(value);
  const normalized = raw
    .replace(/[^\S\r\n]+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\w\s'-]/g, '')
    .trim()
    .toLowerCase();
  const words = normalized.split(/\s+/).filter(Boolean);
  return { raw, normalized, words };
}

function hasRecurringLanguage(normalized) {
  return /\b(every|daily|weekly|monthly|yearly|weekdays?|weekends?)\b/.test(normalized);
}

function fallbackMatchesSimpleAction(words) {
  if (words.length === 1 && VAGUE_FALLBACK_PHRASES.has(words[0])) return false;
  if (words.length >= 2 && words.length <= 8 && SIMPLE_ACTION_WORDS.has(words[0])) return true;
  return words.length === 1 && ONE_WORD_TASKS.has(words[0]);
}

function fallbackSkipMeta(sourceText) {
  const { normalized, words } = normalizeFallbackText(sourceText);
  let reason = 'no_match';
  if (!normalized) reason = 'empty';
  else if (hasRecurringLanguage(normalized)) reason = 'recurring_or_complex';
  else if (words.length > 8) reason = 'long_input';
  else if (words.length === 1 && VAGUE_FALLBACK_PHRASES.has(words[0])) reason = 'too_vague';
  return { reason, wordCount: words.length };
}

function displayFallbackTitle(raw, normalized) {
  const compactRaw = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return compactRaw || normalized;
}

function logFallbackSmoke() {
  if (!__DEV__ || fallbackSmokeLogged) return;
  fallbackSmokeLogged = true;
  if (__DEV__) console.log('[brain-dump-direct-fallback] smoke prepare dinner', Boolean(createSimpleActionFallbackTask('prepare dinner')));
  if (__DEV__) console.log('[brain-dump-direct-fallback] smoke clean room', Boolean(createSimpleActionFallbackTask('clean room')));
  if (__DEV__) console.log('[brain-dump-direct-fallback] smoke stuff', Boolean(createSimpleActionFallbackTask('stuff')));
}

function createSimpleActionFallbackTask(sourceText) {
  const { raw, normalized, words } = normalizeFallbackText(sourceText);
  if (__DEV__) {
    if (__DEV__) console.log('[brain-dump-direct-fallback] actual fallback source', {
      inputType: typeof sourceText,
      extractedTextLength: raw.length,
      firstWordAfterNormalize: words[0] || null,
    });
    if (__DEV__) console.log('[brain-dump-direct-fallback] normalized', {
      rawType: typeof sourceText,
      rawLength: raw.length,
      normalizedLength: normalized.length,
      wordCount: words.length,
      firstWord: words[0] || null,
    });
  }
  if (!normalized || hasRecurringLanguage(normalized) || !fallbackMatchesSimpleAction(words)) return null;

  let category = 'focus';
  let preferredTime = 'anytime';
  let estimatedMinutes = null;

  if (/\b(dinner|supper)\b/.test(normalized) || /\b(prepare|make|cook)\b/.test(normalized) && /\bdinner\b/.test(normalized)) {
    category = 'routine';
    preferredTime = 'evening';
    estimatedMinutes = 30;
  } else if (/\bbreakfast\b/.test(normalized)) {
    category = 'routine';
    preferredTime = 'morning';
    estimatedMinutes = 20;
  } else if (/\blunch\b/.test(normalized)) {
    category = 'routine';
    preferredTime = 'afternoon';
    estimatedMinutes = 20;
  } else if (/\b(clean|wash)\b/.test(normalized)) {
    category = 'routine';
    preferredTime = 'anytime';
    estimatedMinutes = 20;
  } else if (/\b(buy|get|market)\b/.test(normalized)) {
    category = 'routine';
    preferredTime = /\bmarket\b/.test(normalized) ? 'afternoon' : 'anytime';
    estimatedMinutes = 20;
  } else if (/\b(call|email|text)\b/.test(normalized)) {
    category = 'personal';
    preferredTime = 'anytime';
    estimatedMinutes = 10;
  } else if (/\b(study|revise|read)\b/.test(normalized)) {
    category = 'learning';
    preferredTime = 'evening';
    estimatedMinutes = 30;
  } else if (/\b(workout|gym|exercise)\b/.test(normalized)) {
    category = 'health';
    preferredTime = 'morning';
    estimatedMinutes = 30;
  }

  return {
    id: `fallback-${Date.now()}`,
    selected: true,
    title: displayFallbackTitle(raw, normalized),
    category,
    importance: 'a_lot',
    difficulty: '3',
    estimated_minutes: estimatedMinutes,
    preferred_time: preferredTime,
    due_date: null,
    due_time: null,
    source: 'brain_dump_fallback',
  };
}

function normalizeBrainDumpRouteResult(routeResult = {}, sourceText = '') {
  const sourceTasks =
    routeResult?.tasks ??
    routeResult?.data?.tasks ??
    routeResult?.taskDrafts ??
    routeResult?.drafts?.tasks ??
    routeResult?.fallback?.tasks ??
    [];
  const sourceRhythms =
    routeResult?.rhythms ??
    routeResult?.data?.rhythms ??
    routeResult?.rhythmDrafts ??
    routeResult?.drafts?.rhythms ??
    routeResult?.fallback?.rhythms ??
    [];
  let tasks = Array.isArray(sourceTasks) ? sourceTasks : [];
  let rhythms = Array.isArray(sourceRhythms) ? sourceRhythms : [];
  const inputType = routeResult?.input_type ?? routeResult?.inputType ?? routeResult?.data?.input_type ?? null;
  let usedFallback = false;

  if (tasks.length === 0 && rhythms.length === 0) {
    if (__DEV__) console.log('[brain-dump] ai returned empty', {
      inputType,
      taskCount: 0,
      rhythmCount: 0,
    });
    if (__DEV__) console.log('[brain-dump] fallback input shape', {
      type: typeof sourceText,
      hasText: Boolean(String(sourceText ?? '').trim()),
      textLength: String(sourceText ?? '').trim().length,
    });
    if (__DEV__) console.log('[brain-dump] local fallback attempted', { attempted: true });
    logFallbackSmoke();
    const fallbackTask = createSimpleActionFallbackTask(sourceText);
    if (__DEV__) console.log('[brain-dump-direct-fallback] checked', {
      matched: Boolean(fallbackTask),
      reason: fallbackTask ? 'simple_action_phrase' : 'no_match',
    });
    const fallbackTasks = fallbackTask ? [fallbackTask] : [];
    tasks = fallbackTasks;
    usedFallback = fallbackTasks.length > 0;
    if (__DEV__) console.log('[brain-dump] local fallback result', {
      taskCount: fallbackTasks.length,
      rhythmCount: 0,
    });
    if (__DEV__) console.log('[brain-dump-direct-fallback] applied', {
      taskCount: tasks.length,
      usedFallback,
    });
    if (fallbackTasks.length > 0) {
      if (__DEV__) console.log('[brain-dump] fallback task created', { reason: 'simple_action_phrase' });
      if (__DEV__) console.log('[brain-dump] fallback used simple phrase only', {
        taskCount: fallbackTasks.length,
      });
    } else {
      const skipMeta = fallbackSkipMeta(sourceText);
      if (__DEV__) console.log('[brain-dump] fallback skipped long input', {
        reason: skipMeta.reason,
        wordCount: skipMeta.wordCount,
      });
    }
  }

  const normalizedInputType =
    tasks.length > 0 || rhythms.length > 0
      ? rhythms.length > 0 && tasks.length > 0
        ? 'mixed'
        : rhythms.length > 0
          ? 'recurring_rhythm'
          : tasks.length > 1
            ? 'multi_item_dump'
            : 'one_time_task'
      : inputType ?? 'too_vague';

  const normalized = {
    ...routeResult,
    input_type: normalizedInputType,
    tasks,
    rhythms,
    usedFallback,
  };

  if (__DEV__) console.log('[brain-dump] normalized result', {
    taskCount: tasks.length,
    rhythmCount: rhythms.length,
    inputType: normalizedInputType,
    usedFallback,
  });
  return normalized;
}

function extractBrainDumpInputText(inputOverride, currentText) {
  if (typeof inputOverride === 'string') return inputOverride.trim();
  if (inputOverride == null) return String(currentText ?? '').trim();
  const input = inputOverride;
  if (input && typeof input === 'object') {
    const extracted = input.text ?? input.originalText ?? input.rawText ?? '';
    if (__DEV__) {
      console.warn('[brain-dump] received object input', {
        keys: Object.keys(input || {}),
        extractedTextLength: String(extracted ?? '').length,
      });
    }
    return typeof extracted === 'string' && extracted.trim() ? extracted.trim() : String(currentText ?? '').trim();
  }
  return String(currentText ?? '').trim();
}

function labelCase(value) {
  const text = String(value ?? '').replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function rhythmMeta(rhythm) {
  const days =
    rhythm.frequency === 'weekly' && Array.isArray(rhythm.fixed_days) && rhythm.fixed_days.length
      ? rhythm.fixed_days
          .map((day) => WEEKDAY_LABELS[day])
          .filter(Boolean)
          .join(', ')
      : null;
  return [
    rhythm.target_frequency_count && rhythm.target_frequency_unit
      ? `${rhythm.target_frequency_count}x/${rhythm.target_frequency_unit}`
      : labelCase(rhythm.frequency),
    days,
    rhythm.preferred_time && rhythm.preferred_time !== 'anytime' ? labelCase(rhythm.preferred_time) : null,
    rhythm.scheduled_time,
    rhythm.estimated_minutes ? `${rhythm.estimated_minutes} min` : null,
  ]
    .filter(Boolean)
    .join(' • ');
}

function isValidTime(value) {
  if (!value) return true;
  return isValidTimeString(value);
}

function normalizeDurationOption(minutes) {
  if ([5, 15, 30, 60].includes(Number(minutes))) return Number(minutes);
  if (minutes) return 'custom';
  return null;
}

function nowId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function summaryPillValues(values) {
  return values.filter(Boolean).slice(0, 6);
}

function selectedSaveLabel(taskCount, rhythmCount) {
  if (taskCount === 0 && rhythmCount === 0) return 'Select at least one item';
  const taskPart = taskCount === 1 ? '1 task' : `${taskCount} tasks`;
  const rhythmPart = rhythmCount === 1 ? '1 rhythm' : `${rhythmCount} rhythms`;
  if (taskCount > 0 && rhythmCount > 0) return `Add ${taskPart} and ${rhythmPart} to DROME`;
  if (taskCount > 0) return `Add ${taskPart} to DROME`;
  return `Add ${rhythmPart} to DROME`;
}

function titleKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:'"()[\]{}-]/g, ' ')
    .replace(/\s+/g, ' ');
}

function rhythmDuplicateKey(rhythm = {}) {
  const days = Array.isArray(rhythm.fixed_days) ? [...rhythm.fixed_days].sort((a, b) => a - b).join(',') : '';
  const dates = Array.isArray(rhythm.fixed_dates) ? [...rhythm.fixed_dates].sort((a, b) => a - b).join(',') : '';
  return [
    titleKey(rhythm.title),
    rhythm.frequency ?? 'daily',
    rhythm.scheduling_style ?? 'flexible',
    days,
    dates,
    rhythm.target_frequency_count ?? '',
    rhythm.target_frequency_unit ?? '',
    rhythm.preferred_time ?? 'anytime',
    rhythm.scheduled_time ?? '',
  ].join('|');
}

function itemNumber(items, id) {
  const index = items.findIndex((item) => item.id === id);
  return index >= 0 ? index + 1 : 1;
}

function actionabilityPatchForTitle(title) {
  const analysis = analyzeTaskActionability(title);
  return {
    is_actionable: analysis.isActionable,
    non_actionable_reason: analysis.reason,
    original_text: analysis.isActionable ? null : String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
  };
}

function emptyDraft() {
  return {
    id: `manual-${nowId()}`,
    selected: true,
    title: '',
    category: 'focus',
    importance: 'a_lot',
    difficulty: '3',
    estimated_minutes: null,
    preferred_time: 'anytime',
    original_category: 'focus',
    original_preferred_time: 'anytime',
    due_date: null,
    due_time: null,
    is_actionable: true,
    non_actionable_reason: null,
    original_text: null,
  };
}

function taskToRhythmDraft(task) {
  return {
    id: `moved-rhythm-${nowId()}`,
    selected: task.selected !== false,
    expanded: true,
    needs_editing: true,
    title: task.title ?? '',
    frequency: 'weekly',
    scheduling_style: 'flexible',
    fixed_days: [],
    fixed_dates: null,
    preferred_days: null,
    preferred_dates: null,
    target_frequency_count: null,
    target_frequency_unit: null,
    preferred_time: task.preferred_time ?? 'anytime',
    scheduled_time: null,
    estimated_minutes: task.estimated_minutes ?? null,
    duration_option: normalizeDurationOption(task.estimated_minutes),
    auto_surface: true,
    needs_breakdown: false,
    original_preferred_time: task.original_preferred_time ?? task.preferred_time ?? 'anytime',
  };
}

function rhythmToTaskDraft(rhythm) {
  return {
    id: `moved-task-${nowId()}`,
    selected: rhythm.selected !== false,
    title: rhythm.title ?? '',
    category: rhythm.category ?? 'focus',
    importance: 'a_lot',
    difficulty: '3',
    estimated_minutes: rhythm.estimated_minutes ?? null,
    duration_option: normalizeDurationOption(rhythm.estimated_minutes),
    preferred_time: rhythm.preferred_time ?? 'anytime',
    original_category: rhythm.original_category ?? rhythm.category ?? 'focus',
    original_preferred_time: rhythm.original_preferred_time ?? rhythm.preferred_time ?? 'anytime',
    due_date: null,
    due_time: null,
    ...actionabilityPatchForTitle(rhythm.title ?? ''),
  };
}

function dateDraftAsDate(value) {
  const safe = isValidDateString(value) ? value : getTodayDateString();
  return new Date(`${safe}T12:00:00`);
}

function timeDraftAsDate(value) {
  const safe = isValidTimeString(value) ? value : '09:00';
  const [hour, minute] = safe.split(':').map(Number);
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function waitForInteractions() {
  return new Promise((resolve) => {
    InteractionManager.runAfterInteractions(resolve);
  });
}

function pickerErrorMessage(error) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  if (message.includes('different document picking in progress') || message.includes('picker')) {
    return 'Another picker is already open. Try again.';
  }
  return 'Could not open that picker. Try again.';
}

function pickerKindErrorMessage(kind, error) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  if (message.includes('different document picking in progress')) {
    return 'Another picker is already open. Try again.';
  }
  if (kind === 'camera') {
    return "Picker couldn't open. Try again.";
  }
  if (kind === 'photo') {
    return "Photo picker couldn't open. Try again.";
  }
  if (kind === 'file') {
    return "File picker couldn't open. Try again.";
  }
  return pickerErrorMessage(error);
}

export default function BrainDumpScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const inputRef = useRef(null);
  const pickerInProgressRef = useRef(false);
  const analyzingAttachmentRef = useRef(false);
  const savingRef = useRef(false);
  const { user } = useAuth();
  const routePayload = useMemo(
    () =>
      normalizeQuickCapturePayload({
        text: params.text,
        source: params.source,
      }, { source: 'share', maxLength: MAX_DUMP_LENGTH }),
    [params.source, params.text],
  );
  const externalRouteText = routePayload.text;
  const externalRouteSource = routePayload.source;
  const externalUnsupportedFile = params.unsupportedFile === '1';

  const [dumpText, setDumpText] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [rhythmDrafts, setRhythmDrafts] = useState([]);
  const [mode, setMode] = useState('input');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [premiumGate, setPremiumGate] = useState(null);
  const [showVoiceSheet, setShowVoiceSheet] = useState(false);
  const [showAttachmentSheet, setShowAttachmentSheet] = useState(false);
  const [selectedAttachment, setSelectedAttachment] = useState(null);
  const [isAnalyzingAttachment, setIsAnalyzingAttachment] = useState(false);
  const [isPickerActive, setIsPickerActive] = useState(false);
  const [attachmentEmptyState, setAttachmentEmptyState] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState(null);
  const [draftSource, setDraftSource] = useState('brain_dump');
  const [attachmentDraftSource, setAttachmentDraftSource] = useState(null);
  const [routeUsedAi, setRouteUsedAi] = useState(false);
  const [routeUsedVoice, setRouteUsedVoice] = useState(false);
  const [rhythmReviewError, setRhythmReviewError] = useState(null);
  const [taskReviewError, setTaskReviewError] = useState(null);
  const [rhythmReviewErrorId, setRhythmReviewErrorId] = useState(null);
  const [taskReviewErrorId, setTaskReviewErrorId] = useState(null);
  const [taskDatePickerId, setTaskDatePickerId] = useState(null);
  const [taskTimePickerId, setTaskTimePickerId] = useState(null);
  const [rhythmTimePickerId, setRhythmTimePickerId] = useState(null);
  const [pickerDraft, setPickerDraft] = useState('');
  const [pickerError, setPickerError] = useState(null);

  const selectedTaskCount = drafts.filter((draft) => draft.selected && draft.title.trim()).length;
  const selectedRhythmCount = rhythmDrafts.filter((draft) => draft.selected && draft.title.trim()).length;
  const selectedCount = selectedTaskCount + selectedRhythmCount;
  const rejectedTaskCount = drafts.filter((draft) => !draft.selected || !draft.title.trim()).length;
  const rejectedRhythmCount = rhythmDrafts.filter((draft) => !draft.selected || !draft.title.trim()).length;
  const rejectedCount = rejectedTaskCount + rejectedRhythmCount;
  const canProcess = dumpText.trim().length > 0 && !isProcessing;
  const canSave = selectedCount > 0 && !isSaving;
  const saveLabel = selectedSaveLabel(selectedTaskCount, selectedRhythmCount);

  useEffect(() => {
    trackFeatureOpened('brain_dump');
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function restoreExternalIntake() {
      const pending = await getPendingExternalIntake().catch(() => null);
      const payload = externalRouteText
        ? { text: externalRouteText, source: externalRouteSource }
        : pending?.route === 'brain_dump'
          ? pending.payload
          : null;

      if (!payload || cancelled) {
        return;
      }

      const unsupportedFile = payload.hasFile && payload.fileTextExtracted !== true && !payload.text;
      if (unsupportedFile || externalUnsupportedFile) {
        setDumpText('');
        setDraftSource(payload.source ?? 'android_share');
        setMode('input');
        setMessage("DROME can't read this file type yet. Try sharing text, .txt, .md, or .csv for now.");
        await markPendingExternalIntakeHandled().catch((error) => {
          if (__DEV__) {
            console.warn('[brain-dump] pending intake handled skipped:', error?.message ?? error);
          }
        });
        if (__DEV__) {
          console.log('[external-intake] unsupported file intake restored', {
            source: payload.source ?? 'share',
            fileExtension: payload.fileName ? String(payload.fileName).split('.').pop()?.toLowerCase() ?? null : null,
            mimeType: payload.mimeType ?? null,
            fileSize: payload.fileSize ?? null,
          });
        }
        return;
      }

      if (!payload.text) {
        return;
      }

      setDumpText(payload.text.slice(0, MAX_DUMP_LENGTH));
      setDraftSource(payload.source ?? 'brain_dump');
      setMode('input');
      setMessage('Ready when you are. Review before saving anything.');
      await markPendingExternalIntakeHandled().catch((error) => {
        if (__DEV__) {
          console.warn('[brain-dump] pending intake handled skipped:', error?.message ?? error);
        }
      });
      if (__DEV__) {
        console.log('[external-intake] pending intake restored', {
          route: 'brain_dump',
          source: payload.source ?? 'share',
          textLength: payload.text.length,
        });
      }
    }

    void restoreExternalIntake();
    return () => {
      cancelled = true;
    };
  }, [externalRouteSource, externalRouteText, externalUnsupportedFile]);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
        },
        keyboard: {
          flex: 1,
        },
        content: {
          flexGrow: 1,
          paddingTop: Math.max(insets.top, 18) + 14,
          paddingBottom: Math.max(insets.bottom, 18) + 22,
          paddingHorizontal: 22,
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 30,
        },
        wordmark: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '700',
          letterSpacing: 2.8,
          color: UI.text,
        },
        iconButton: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        hero: {
          marginBottom: 18,
        },
        title: {
          fontFamily: TYPE.sans,
          fontSize: 30,
          lineHeight: 35,
          fontWeight: '500',
          color: UI.text,
          letterSpacing: 0,
        },
        subtext: {
          marginTop: 8,
          maxWidth: 285,
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 20,
          color: UI.muted,
        },
        dumpCard: {
          minHeight: mode === 'input' ? 166 : 112,
          borderRadius: 18,
          padding: 16,
          marginBottom: 14,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
          shadowColor: UI.blue,
          shadowOpacity: 0.08,
          shadowRadius: 22,
          shadowOffset: { width: 0, height: 0 },
        },
        input: {
          flex: 1,
          minHeight: 104,
          padding: 0,
          textAlignVertical: 'top',
          fontFamily: TYPE.sans,
          fontSize: 17,
          lineHeight: 25,
          color: UI.text,
        },
        dumpFooter: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 14,
        },
        iconRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        softIcon: {
          width: 34,
          height: 34,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
        },
        premiumBackdrop: {
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: 'rgba(0, 0, 0, 0.56)',
        },
        premiumSheet: {
          padding: 20,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          borderTopLeftRadius: 26,
          borderTopRightRadius: 26,
          backgroundColor: 'rgba(18, 23, 33, 0.96)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        premiumIcon: {
          width: 42,
          height: 42,
          borderRadius: 21,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 16,
          backgroundColor: 'rgba(78, 139, 255, 0.12)',
          borderWidth: 1,
          borderColor: UI.borderBlue,
        },
        premiumTitle: {
          fontFamily: TYPE.medium,
          fontSize: 21,
          fontWeight: '700',
          color: UI.text,
        },
        premiumCopy: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
        },
        premiumActions: {
          flexDirection: 'row',
          gap: 10,
          marginTop: 18,
        },
        sheetTitle: {
          fontFamily: TYPE.medium,
          fontSize: 18,
          fontWeight: '700',
          color: UI.text,
          marginBottom: 8,
        },
        sheetCopy: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
          marginBottom: 14,
        },
        sheetOption: {
          minHeight: 48,
          borderRadius: 15,
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 14,
          marginBottom: 10,
        },
        sheetOptionText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
        },
        previewImage: {
          width: '100%',
          height: 220,
          borderRadius: 16,
          marginBottom: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
        },
        filePreview: {
          minHeight: 92,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          marginBottom: 14,
        },
        fileName: {
          marginTop: 8,
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
          textAlign: 'center',
        },
        count: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
        },
        secondaryRow: {
          flexDirection: 'row',
          gap: 10,
          marginBottom: 16,
        },
        secondaryButton: {
          flex: 1,
          height: 44,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryText: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          color: UI.text,
        },
        sectionHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 4,
          marginBottom: 10,
        },
        sectionTitle: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          fontWeight: '700',
          color: UI.text,
        },
        sectionLink: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
        },
        draftCard: {
          borderRadius: 16,
          padding: 12,
          marginBottom: 10,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        draftTop: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        cardTitleWrap: {
          flex: 1,
          minHeight: 34,
          justifyContent: 'center',
        },
        cardTitleText: {
          fontFamily: TYPE.medium,
          fontSize: 14,
          fontWeight: '600',
          color: UI.text,
        },
        summaryRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
          marginTop: 10,
        },
        summaryPill: {
          overflow: 'hidden',
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        check: {
          width: 24,
          height: 24,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: 'rgba(244, 247, 255, 0.22)',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
        },
        checkOn: {
          backgroundColor: UI.blue,
          borderColor: UI.blue2,
        },
        draftInput: {
          flex: 1,
          minHeight: 36,
          borderRadius: 10,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontFamily: TYPE.sans,
          fontSize: 14,
          color: UI.text,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        metaText: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 14,
          color: UI.faint,
        },
        pillRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
          marginTop: 10,
        },
        pill: {
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 999,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        pillOn: {
          backgroundColor: 'rgba(78, 139, 255, 0.22)',
          borderColor: UI.borderBlue,
        },
        pillText: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          color: UI.muted,
        },
        pillTextOn: {
          color: UI.text,
          fontWeight: '600',
        },
        rhythmEditButton: {
          alignSelf: 'flex-start',
          marginTop: 10,
          paddingHorizontal: 10,
          minHeight: 30,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(78, 139, 255, 0.10)',
          borderWidth: 1,
          borderColor: 'rgba(104, 165, 255, 0.22)',
        },
        rhythmEditText: {
          fontFamily: TYPE.medium,
          fontSize: 10,
          color: UI.blue2,
        },
        rhythmEditor: {
          marginTop: 12,
          paddingTop: 12,
          borderTopWidth: 1,
          borderTopColor: 'rgba(255, 255, 255, 0.07)',
        },
        rhythmFieldLabel: {
          marginTop: 10,
          fontFamily: TYPE.medium,
          fontSize: 9,
          fontWeight: '700',
          color: UI.faint,
          textTransform: 'uppercase',
        },
        compactInput: {
          minHeight: 38,
          marginTop: 8,
        },
        inlineError: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 14,
          color: UI.blue2,
        },
        duplicateText: {
          alignSelf: 'flex-start',
          marginTop: 8,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
          overflow: 'hidden',
          fontFamily: TYPE.medium,
          fontSize: 10,
          color: UI.muted,
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        emptyPanel: {
          padding: 16,
          borderRadius: 18,
          marginBottom: 14,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        emptyText: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 20,
          color: UI.text,
          marginBottom: 12,
        },
        message: {
          minHeight: 18,
          marginBottom: 8,
          textAlign: 'center',
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
        },
        primary: {
          height: 54,
          borderRadius: 27,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 'auto',
          backgroundColor: UI.cta,
          shadowColor: UI.blue,
          shadowOpacity: 0.22,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        primaryDisabled: {
          opacity: 0.45,
        },
        primaryContent: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        },
        primaryText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '700',
          color: '#08111F',
        },
      }),
    [insets, mode],
  );

  function updateDraft(id, patch) {
    setTaskReviewError(null);
    setTaskReviewErrorId(null);
    setDrafts((items) =>
      items.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        return Object.prototype.hasOwnProperty.call(patch, 'title')
          ? { ...next, ...actionabilityPatchForTitle(next.title) }
          : next;
      }),
    );
  }

  function updateRhythmDraft(id, patch) {
    setRhythmReviewError(null);
    setRhythmReviewErrorId(null);
    setRhythmDrafts((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function removeDraft(id) {
    setTaskReviewError(null);
    setTaskReviewErrorId(null);
    setDrafts((items) => items.filter((item) => item.id !== id));
  }

  function removeRhythmDraft(id) {
    setRhythmReviewError(null);
    setRhythmReviewErrorId(null);
    setRhythmDrafts((items) => items.filter((item) => item.id !== id));
  }

  function moveTaskToRhythm(id) {
    setTaskReviewError(null);
    setTaskReviewErrorId(null);
    setRhythmReviewError(null);
    setRhythmReviewErrorId(null);
    const task = drafts.find((item) => item.id === id);
    if (!task) return;
    setDrafts((items) => items.filter((item) => item.id !== id));
    setRhythmDrafts((items) => [taskToRhythmDraft(task), ...items]);
    setMessage('Pick how often this should repeat.');
  }

  function moveRhythmToTask(id) {
    setTaskReviewError(null);
    setTaskReviewErrorId(null);
    setRhythmReviewError(null);
    setRhythmReviewErrorId(null);
    const rhythm = rhythmDrafts.find((item) => item.id === id);
    if (!rhythm) return;
    setRhythmDrafts((items) => items.filter((item) => item.id !== id));
    setDrafts((items) => [rhythmToTaskDraft(rhythm), ...items]);
    setMessage(null);
  }

  function toggleRhythmDay(id, day) {
    setRhythmReviewError(null);
    setRhythmReviewErrorId(null);
    setRhythmDrafts((items) =>
      items.map((item) => {
        if (item.id !== id) return item;
        const current = Array.isArray(item.fixed_days) ? item.fixed_days : [];
        const next = current.includes(day)
          ? current.filter((value) => value !== day)
          : [...current, day].sort((a, b) => a - b);
        return { ...item, fixed_days: next, scheduling_style: 'fixed', frequency: 'weekly' };
      }),
    );
  }

  function openTaskDraftDatePicker(draft) {
    setPickerDraft(formatDateInput(draft.due_date) || getTodayDateString());
    setPickerError(null);
    setTaskDatePickerId(draft.id);
  }

  function openTaskDraftTimePicker(draft) {
    setPickerDraft(parseTimeInput(draft.due_time) || '09:00');
    setPickerError(null);
    setTaskTimePickerId(draft.id);
  }

  function openRhythmDraftTimePicker(draft) {
    setPickerDraft(parseTimeInput(draft.scheduled_time) || '09:00');
    setPickerError(null);
    setRhythmTimePickerId(draft.id);
  }

  function closeReviewPicker() {
    setTaskDatePickerId(null);
    setTaskTimePickerId(null);
    setRhythmTimePickerId(null);
    setPickerDraft('');
    setPickerError(null);
  }

  function validateRhythmDrafts(items) {
    for (const draft of items) {
      if (!draft.title.trim()) {
        return { id: draft.id, message: `Rhythm ${itemNumber(rhythmDrafts, draft.id)} needs a title.` };
      }
      if (
        draft.frequency === 'weekly' &&
        draft.scheduling_style === 'fixed' &&
        (!Array.isArray(draft.fixed_days) || draft.fixed_days.length === 0)
      ) {
        return { id: draft.id, message: `Rhythm ${itemNumber(rhythmDrafts, draft.id)} needs at least one day.` };
      }
      if (draft.scheduled_time && !isValidTime(draft.scheduled_time)) {
        return { id: draft.id, message: `Rhythm ${itemNumber(rhythmDrafts, draft.id)} needs HH:MM for exact time.` };
      }
    }
    return null;
  }

  function validateTaskDrafts(items) {
    for (const draft of items) {
      if (!draft.title.trim()) {
        return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs a title.` };
      }
      if (draft.due_date) {
        const date = formatDateInput(draft.due_date);
        if (!isValidDateString(date)) {
          return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs YYYY-MM-DD for due date.` };
        }
        if (isPastDate(date)) {
          return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs today or a future date.` };
        }
      }
      if (draft.due_time) {
        if (!isValidTimeString(draft.due_time)) {
          return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs HH:MM for exact time.` };
        }
        if (!draft.due_date) {
          return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs a date before exact time.` };
        }
        if (isPastDateTime(draft.due_date, draft.due_time)) {
          return { id: draft.id, message: `Task ${itemNumber(drafts, draft.id)} needs a future time.` };
        }
      }
    }
    return null;
  }

  function addManualDraft() {
    setDrafts((items) => [emptyDraft(), ...items]);
    setMode('review');
    setMessage(null);
    setAttachmentEmptyState(false);
  }

  async function sendToQuickCapture() {
    const text = dumpText.trim();
    if (!text) {
      setMessage('Add something first.');
      return;
    }

    const payload = { text, source: draftSource || externalRouteSource || 'share' };
    await setPendingQuickCapturePayload(payload, { source: payload.source }).catch((error) => {
      if (__DEV__) {
        console.warn('[brain-dump] quick capture handoff skipped:', error?.message ?? error);
      }
    });
    await setPendingExternalIntake(
      payload,
      { route: 'quick_capture', confidence: 1, reasons: ['user_override'], score: -99 },
    ).catch(() => {});
    if (__DEV__) {
      console.log('[external-intake] user override used', {
        from: 'brain_dump',
        to: 'quick_capture',
        source: payload.source,
      });
    }
    router.replace({
      pathname: '/quick-capture',
      params: { text, source: payload.source },
    });
  }

  async function annotateExistingDrafts(taskItems = [], rhythmItems = []) {
    if (!user?.id) {
      return { tasks: taskItems, rhythms: rhythmItems, hadDuplicates: false };
    }

    try {
      const [queueItems, existingRhythms] = await Promise.all([
        getActiveQueue(user.id).catch(() => []),
        getRhythms(user.id).catch(() => []),
      ]);
      const taskTitles = new Set(
        queueItems
          .filter((item) => item.source !== 'rhythm' && item.type !== 'rhythm_instance')
          .map((item) => titleKey(item.title))
          .filter(Boolean),
      );
      const rhythmKeys = new Set(existingRhythms.map((item) => rhythmDuplicateKey(item)).filter(Boolean));
      let hadDuplicates = false;

      const tasks = taskItems.map((item) => {
        const exists = taskTitles.has(titleKey(item.title));
        hadDuplicates = hadDuplicates || exists;
        const actionability = actionabilityPatchForTitle(item.title);
        if (actionability.is_actionable === false) {
          trackEvent('task_actionability_flagged', {
            reason: actionability.non_actionable_reason,
            source: draftSource,
            category: item.category,
          });
        }
        const withPrediction = {
          ...item,
          original_category: item.original_category ?? item.category ?? null,
          original_preferred_time: item.original_preferred_time ?? item.preferred_time ?? null,
          ...actionability,
        };
        return exists ? { ...withPrediction, selected: false, already_exists: true } : withPrediction;
      });
      const rhythms = rhythmItems.map((item) => {
        const exists = rhythmKeys.has(rhythmDuplicateKey(item));
        hadDuplicates = hadDuplicates || exists;
        const withPrediction = {
          ...item,
          original_preferred_time: item.original_preferred_time ?? item.preferred_time ?? null,
        };
        return exists ? { ...withPrediction, selected: false, already_exists: true } : withPrediction;
      });

      return { tasks, rhythms, hadDuplicates };
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] duplicate check skipped:', error?.message ?? error);
      }
      return { tasks: taskItems, rhythms: rhythmItems, hadDuplicates: false };
    }
  }

  async function processDump(inputOverride = null, options = {}) {
    const sourceText = extractBrainDumpInputText(inputOverride, dumpText);
    if (__DEV__) console.log('[brain-dump-input] process read', {
      stateTextLength: dumpText?.length || 0,
      trimmedLength: sourceText?.length || 0,
      hasText: sourceText.length > 0,
    });
    if (__DEV__) console.log('[brain-dump] process tapped', { textLength: sourceText.length, hasText: Boolean(sourceText) });
    if (!sourceText) {
      setMessage('Add a little text first.');
      return;
    }
    if (isProcessing) {
      if (__DEV__) console.log('[brain-dump] process blocked', { reason: 'already_processing' });
      return;
    }

    setIsProcessing(true);
    setMessage('Reading your dump...');

    try {
      const premium = await isPremium(user?.id);
      const network = await NetInfo.fetch().catch(() => ({ isConnected: false }));
      const useAI = Boolean(premium && network.isConnected);
      if (__DEV__) console.log('[brain-dump] starting route');
      if (__DEV__) console.log('[brain-dump] selected parser', {
        parserName: useAI ? 'ai-brain-dump' : 'rules',
        useAI,
        premium,
      });

      if (premium && network.isConnected) {
        if (__DEV__) {
          if (__DEV__) console.log('[brain-dump] AI route attempted', {
            premium,
            online: network.isConnected,
            textLength: sourceText.length,
          });
        }
      }

      const routeResult = await routeNaturalInput(sourceText, 'brain_dump', {
        userId: user?.id,
        isPremium: premium,
        isOnline: Boolean(network.isConnected),
      });
      const routed = normalizeBrainDumpRouteResult(routeResult, sourceText);
      let tasks = Array.isArray(routed.tasks) ? routed.tasks : [];
      const rhythms = Array.isArray(routed.rhythms) ? routed.rhythms : [];
      let offlineFallbackUsed = false;
      let offlineFallbackType = null;
      let aiFallbackUsed = false;

      if (premium && !network.isConnected) {
        if (tasks.length === 0 && rhythms.length === 0) {
          const offlineFallback = createOfflineTaskDrafts(sourceText);
          tasks = offlineFallback.tasks;
          offlineFallbackUsed = tasks.length > 0;
          offlineFallbackType = offlineFallback.fallbackType;
          if (!offlineFallbackUsed) {
            trackEvent('offline_brain_dump_fallback_used', {
              premium: true,
              fallback_type: 'empty',
            });
            setMessage(getOfflineBrainDumpEmptyMessage());
            setMode('input');
            return;
          }
        } else {
          offlineFallbackUsed = true;
          offlineFallbackType = rhythms.length > 0 && tasks.length > 0 ? 'mixed' : rhythms.length > 0 ? 'rhythm' : 'task';
        }
        trackEvent('offline_brain_dump_fallback_used', {
          premium: true,
          fallback_type: offlineFallbackType,
        });
        trackEvent('ai_fallback_used', {
          premium: true,
          fallback_type: offlineFallbackType,
        });
      } else if (tasks.length === 0 && rhythms.length === 0 && premium && network.isConnected && !routed.used_ai) {
        const aiFallback = createOfflineTaskDrafts(sourceText);
        tasks = aiFallback.tasks;
        aiFallbackUsed = tasks.length > 0;
        if (aiFallbackUsed) {
          trackEvent('ai_fallback_used', {
            premium: true,
            fallback_type: aiFallback.fallbackType,
          });
        }
      }
      if (__DEV__) console.log('[brain-dump] parser returned', {
        hasData: Boolean(routed),
        hasError: false,
        taskCount: tasks.length,
        rhythmCount: rhythms.length,
        errorType: routed?.error_type ?? null,
      });

      if (__DEV__) {
        if (__DEV__) console.log('[brain-dump] route result', {
          inputType: routed.input_type,
          usedAi: routed.used_ai,
          taskCount: tasks.length,
          rhythmCount: rhythms.length,
        });
      }
      if (__DEV__) console.log('[brain-dump-debug] FINAL before review', {
        taskCount: tasks.length,
        rhythmCount: rhythms.length,
        usedFallback: routed.usedFallback === true,
        inputType: routed.input_type,
      });
      const reviewed = await annotateExistingDrafts(tasks, rhythms);
      if (__DEV__) console.log('[brain-dump] mapped drafts', {
        taskDraftCount: reviewed.tasks.length,
        rhythmDraftCount: reviewed.rhythms.length,
      });
      setDrafts(reviewed.tasks);
      setRhythmDrafts(reviewed.rhythms);
      setDraftSource((current) => (current === 'attachment_dump' ? 'brain_dump' : current || 'brain_dump'));
      setAttachmentDraftSource(null);
      setRouteUsedAi(routed.used_ai);
      setRouteUsedVoice(options.usedVoice === true);
      setRhythmReviewError(null);
      setTaskReviewError(null);
      setRhythmReviewErrorId(null);
      setTaskReviewErrorId(null);
      setMode('review');
      const offlineAiMessage = offlineFallbackUsed ? getOfflineBrainDumpMessage({ premium }) : null;
      const aiFallbackMessage = aiFallbackUsed ? 'AI sorting is unavailable right now, so DROME used a local fallback.' : null;
      setMessage(
        reviewed.hadDuplicates
          ? 'Some items may already exist in DROME.'
          : offlineAiMessage ?? aiFallbackMessage ?? (premium && network.isConnected && !routed.used_ai ? null : routed.message),
      );
      setAttachmentEmptyState(false);
      void trackWorkActivity('brain_dump_processed', {
        userId: user?.id,
      });
      trackEvent('brain_dump_processed', {
        task_count: reviewed.tasks.length,
        rhythm_count: reviewed.rhythms.length,
        used_ai: routed.used_ai,
        used_voice: options.usedVoice === true,
      });
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] process failed:', error?.message ?? error);
      }
      setMessage('Could not process that yet. Your dump is still here.');
    } finally {
      setIsProcessing(false);
    }
  }

  async function openVoiceDump() {
    setPermissionMessage(null);
    const premium = await isPremium(user?.id);
    if (!premium) {
      trackEvent('brain_dump_voice_gate_shown', {
        trigger_reason: 'mic_button',
        premium_required: true,
      });
      trackEvent('premium_feature_blocked', {
        feature: 'voice_dump',
      });
      setPremiumGate({
        icon: 'microphone',
        title: 'Voice Dump is a premium feature.',
        copy: 'Speak freely and let DROME turn it into tasks.',
        triggerReason: 'voice_dump',
      });
      return;
    }

    try {
      const currentPermission = await getRecordingPermissionsAsync();
      const permission = currentPermission.granted
        ? currentPermission
        : await requestRecordingPermissionsAsync();

      if (!permission.granted) {
        setPermissionMessage('Microphone access is needed for Voice Dump.');
        return;
      }

      trackEvent('brain_dump_voice_opened', {
        premium_required: true,
      });
      setShowVoiceSheet(true);
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] voice permission failed:', error?.message ?? error);
      }
      setPermissionMessage('Microphone access is needed for Voice Dump.');
    }
  }

  async function ensureAttachmentPremium() {
    const premium = await isPremium(user?.id);
    if (premium) {
      return true;
    }

    trackEvent('premium_feature_blocked', {
      feature: 'attachment_dump',
    });
    setPremiumGate({
      icon: 'paperclip',
      title: 'Attachment Dump is a premium feature.',
      copy: 'Turn screenshots, photos, and files into clear next steps.',
      triggerReason: 'attachment_dump',
    });
    return false;
  }

  async function openCameraDump() {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] camera tapped');
    }
    if (!(await ensureAttachmentPremium())) {
      return;
    }
    await openAttachmentPicker('camera');
  }

  async function openAttachmentOptions() {
    if (pickerInProgressRef.current) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] picker already active, ignoring tap');
      }
      return;
    }
    setPermissionMessage(null);
    setMessage(null);
    if (await ensureAttachmentPremium()) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] menu opened');
      }
      setShowAttachmentSheet(true);
    }
  }

  async function openAttachmentPicker(kind) {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] option pressed', kind);
      if (kind === 'photo' && __DEV__) console.log('[attachment] gallery tapped');
      if (kind === 'file' && __DEV__) console.log('[attachment] file tapped');
    }

    if (pickerInProgressRef.current) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] picker already active, ignoring tap');
      }
      return;
    }

    pickerInProgressRef.current = true;
    setIsPickerActive(true);
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] picker lock true');
      if (__DEV__) console.log('[attachment] closing menu before picker');
    }

    try {
      setShowAttachmentSheet(false);
      setMessage(null);
      setPermissionMessage(null);
      await waitForInteractions();
      await wait(200);

      if (kind === 'camera') {
        trackEvent('attachment_dump_started', { source: 'camera' });
        const currentPermission = await ImagePicker.getCameraPermissionsAsync();
        const permission = currentPermission.granted
          ? currentPermission
          : await ImagePicker.requestCameraPermissionsAsync();

        if (!permission.granted) {
          trackEvent('attachment_dump_permission_denied', { source: 'camera' });
          setPermissionMessage('Camera access is needed to capture a dump.');
          return;
        }

        const result = await pickImageFromCamera();
        if (!result.cancelled && result.file) {
          handleAttachmentSelected(result.file);
        }
        return;
      }

      if (kind === 'photo') {
        trackEvent('attachment_dump_started', { source: 'gallery' });
        const currentPermission = await ImagePicker.getMediaLibraryPermissionsAsync();
        const permission = currentPermission.granted
          ? currentPermission
          : await ImagePicker.requestMediaLibraryPermissionsAsync();

        if (!permission.granted) {
          trackEvent('attachment_dump_permission_denied', { source: 'gallery' });
          setPermissionMessage('Photo access is needed to choose a dump.');
          return;
        }

        const result = await pickImageFromGallery();
        if (!result.cancelled && result.file) {
          handleAttachmentSelected(result.file);
        }
        return;
      }

      if (kind === 'file') {
        trackEvent('attachment_dump_started', { source: 'file' });
        const result = await pickFile();
        if (!result.cancelled && result.file) {
          handleAttachmentSelected(result.file);
        }
      }
    } catch (error) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] picker error message', error?.message ?? String(error));
        if (__DEV__) console.log('[attachment] picker error', { message: error?.message ?? String(error) });
      }
      setMessage(pickerKindErrorMessage(kind, error));
      trackEvent('attachment_dump_failed', {
        source: kind === 'photo' ? 'gallery' : kind,
        reason_type: 'picker_failed',
      });
    } finally {
      pickerInProgressRef.current = false;
      setIsPickerActive(false);
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] picker lock false');
      }
    }
  }

  function handleAttachmentSelected(file) {
    const validation = validateAttachment(file);
    if (!validation.ok) {
      setMessage(validation.message);
      trackEvent('attachment_dump_failed', {
        source: file?.source ?? 'file',
        reason_type: validation.reasonType,
      });
      return;
    }

    setSelectedAttachment(validation.file);
    trackEvent('attachment_dump_selected', {
      source: validation.file.source,
      file_type: validation.file.mimeType,
      file_size_bucket: getFileSizeBucket(validation.file.size),
    });
  }

  async function analyzeSelectedAttachment() {
    if (__DEV__) {
      if (__DEV__) console.log('[attachment] analyze tapped');
      if (__DEV__) console.log('[attachment] selected source', selectedAttachment?.source ?? null);
      if (__DEV__) console.log('[attachment] has file', Boolean(selectedAttachment));
    }

    if (!selectedAttachment || isAnalyzingAttachment || analyzingAttachmentRef.current) {
      return;
    }

    analyzingAttachmentRef.current = true;
    setIsAnalyzingAttachment(true);
    setMessage(null);
    trackEvent('attachment_dump_analyze_started', {
      source: selectedAttachment.source,
      file_type: selectedAttachment.mimeType,
    });

    try {
      const premium = await isPremium(user?.id);
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] invoke analyze-attachment-dump');
      }
      const result = await analyzeAttachmentForTasks(selectedAttachment, user?.id, premium);
      if (!result.ok) {
        setSelectedAttachment(null);
        setMessage(result.message);
        trackEvent('attachment_dump_failed', {
          source: selectedAttachment.source,
          reason_type: result.reasonType,
        });
        return;
      }

      const extracted = mapAttachmentResultToReviewDrafts(result.result);
      const reviewed = await annotateExistingDrafts(extracted.tasks, extracted.rhythms);
      trackEvent('attachment_dump_analyze_completed', {
        source: selectedAttachment.source,
        file_type: selectedAttachment.mimeType,
        can_extract_items: result.result?.can_extract_items === true,
        can_extract_tasks: result.result?.can_extract_tasks === true || result.result?.can_extract_items === true,
        task_count: reviewed.tasks.length,
        rhythm_count: reviewed.rhythms.length,
      });

      setSelectedAttachment(null);
      setDrafts(reviewed.tasks);
      setRhythmDrafts(reviewed.rhythms);
      setDraftSource('attachment_dump');
      setAttachmentDraftSource(selectedAttachment.source);
      setRouteUsedAi(false);
      setRhythmReviewError(null);
      setTaskReviewError(null);
      setRhythmReviewErrorId(null);
      setTaskReviewErrorId(null);
      setMode('review');
      setAttachmentEmptyState(reviewed.tasks.length === 0 && reviewed.rhythms.length === 0);
      setMessage(reviewed.hadDuplicates ? 'Some items may already exist in DROME.' : null);
    } catch (error) {
      if (__DEV__) {
        if (__DEV__) console.log('[attachment] analyze error', { message: error?.message ?? String(error) });
      }
      setMessage("Attachment analysis isn't available right now.");
      trackEvent('attachment_dump_failed', {
        source: selectedAttachment.source,
        reason_type: 'analyze_failed',
      });
    } finally {
      analyzingAttachmentRef.current = false;
      setIsAnalyzingAttachment(false);
    }
  }

  async function saveAcceptedItems() {
    if (isSaving || savingRef.current) {
      if (__DEV__) console.log('[task-create] duplicate submit blocked');
      return;
    }
    if (!user?.id) {
      setMessage('Sign in again to add tasks.');
      return;
    }

    const selectedTaskDrafts = drafts.filter((draft) => draft.selected && draft.title.trim());
    const selectedRhythmDrafts = rhythmDrafts.filter((draft) => draft.selected && draft.title.trim());
    const acceptedTaskItems = selectedTaskDrafts
      .map((draft) => ({
        draft,
        payload: {
          title: draft.title.trim(),
          category: draft.category,
          importance: draft.importance,
          difficulty: draft.difficulty,
          type: draft.estimated_minutes ? `estimate_${draft.estimated_minutes}` : null,
          estimated_minutes: draft.estimated_minutes ?? null,
          preferred_time: draft.preferred_time ?? 'anytime',
          due_date: normalizeTaskDueDate(draft.due_date),
          due_time: draft.due_time ?? null,
          source: draftSource,
          status: 'active',
          is_actionable: draft.is_actionable !== false,
          non_actionable_reason: draft.non_actionable_reason ?? null,
          original_text: draft.original_text ?? null,
        },
      }));
    const acceptedTasks = acceptedTaskItems.map((item) => item.payload);
    const acceptedRhythmItems = selectedRhythmDrafts
      .map((draft) => ({
        draft,
        payload: {
          title: draft.title.trim(),
          frequency: draft.frequency ?? 'daily',
          scheduling_style: draft.scheduling_style ?? 'flexible',
          target_frequency_count: draft.target_frequency_count ?? null,
          target_frequency_unit: draft.target_frequency_unit ?? null,
          fixed_days: draft.frequency === 'weekly' && draft.scheduling_style === 'fixed' ? draft.fixed_days : null,
          fixed_dates: draft.frequency === 'monthly' && draft.scheduling_style === 'fixed' ? draft.fixed_dates : null,
          preferred_days: draft.preferred_days ?? null,
          preferred_dates: draft.preferred_dates ?? null,
          scheduled_day: Array.isArray(draft.fixed_days) ? draft.fixed_days[0] : null,
          scheduled_month_day: Array.isArray(draft.fixed_dates) ? draft.fixed_dates[0] : null,
          preferred_time: draft.preferred_time ?? 'anytime',
          scheduled_time: draft.scheduled_time ?? null,
          estimated_minutes: draft.estimated_minutes ?? null,
          auto_surface: draft.auto_surface !== false,
          needs_breakdown: draft.needs_breakdown === true,
          source: draftSource === 'attachment_dump' ? 'attachment_dump' : 'brain_dump',
        },
      }));
    const acceptedRhythms = acceptedRhythmItems.map((item) => item.payload);

    const taskError = validateTaskDrafts(drafts.filter((draft) => draft.selected));
    if (taskError) {
      setTaskReviewError(taskError.message);
      setTaskReviewErrorId(taskError.id);
      setMessage(taskError.message);
      return;
    }

    const rhythmError = validateRhythmDrafts(rhythmDrafts.filter((draft) => draft.selected));
    if (rhythmError) {
      setRhythmReviewError(rhythmError.message);
      setRhythmReviewErrorId(rhythmError.id);
      setMessage(rhythmError.message);
      return;
    }

    if (acceptedTasks.length === 0 && acceptedRhythms.length === 0) {
      setMessage('Choose at least one item to add.');
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    setMessage(null);
    const savedTaskDraftIds = new Set();
    const savedRhythmDraftIds = new Set();

    try {
      if (__DEV__) {
        if (__DEV__) console.log('[review-save] selected task count', acceptedTasks.length);
        if (__DEV__) console.log('[review-save] selected rhythm count', acceptedRhythms.length);
      }
      const taskFailures = [];
      for (let index = 0; index < acceptedTaskItems.length; index += 1) {
        const { draft, payload } = acceptedTaskItems[index];
        try {
          await createTaskFromDraft(payload, { userId: user.id, source: draftSource });
          savedTaskDraftIds.add(draft.id);
          void trackBehavioralEvent('task_created', {
            userId: user.id,
            task_category: payload.category,
            difficulty_level: payload.difficulty,
            source: draftSource,
            metadata: {
              has_due_date: Boolean(payload.due_date),
              has_estimated_minutes: Boolean(payload.estimated_minutes),
              is_actionable: payload.is_actionable !== false,
            },
          });
          if (payload.is_actionable === false) {
            trackEvent('task_actionability_saved_original', {
              reason: payload.non_actionable_reason,
              source: draftSource,
              category: payload.category,
            });
          }
        } catch (error) {
          taskFailures.push({ index, error });
          if (__DEV__) {
            console.warn('[review-save] task save failed', {
              index: index + 1,
              message: error?.message ?? String(error),
            });
          }
        }
      }
      if (taskFailures.length > 0) {
        throw new Error(`${taskFailures.length} task${taskFailures.length === 1 ? '' : 's'} could not be saved.`);
      }
      selectedTaskDrafts.forEach((draft) => {
        const correction = buildCorrectionFromDraftChange({
          source: draftSource === 'attachment_dump' ? 'task_review' : 'brain_dump',
          originalDraft: draft,
          updatedDraft: draft,
        });
        if (correction) {
          void submitClassificationCorrection(correction);
        }
      });
      if (acceptedRhythms.length > 0) {
        const rhythmResults = [];
        for (let index = 0; index < acceptedRhythmItems.length; index += 1) {
          if (__DEV__) {
            if (__DEV__) console.log('[review-save] saving rhythm index/count', {
              index: index + 1,
              count: acceptedRhythms.length,
            });
          }
          const { draft, payload } = acceptedRhythmItems[index];
          try {
            const saved = await createRhythmFromDraft(payload, {
              userId: user.id,
              source: draftSource === 'attachment_dump' ? 'attachment_dump' : draftSource,
            });
            savedRhythmDraftIds.add(draft.id);
            rhythmResults.push({ status: 'fulfilled', value: saved });
            if (__DEV__) {
              if (__DEV__) console.log('[review-save] rhythm saved local true/false remoteQueuedOrSaved true/false', {
                local: Boolean(saved),
                remoteQueuedOrSaved: true,
              });
            }
          } catch (error) {
            rhythmResults.push({ status: 'rejected', reason: error });
            if (__DEV__) {
              console.warn('[review-save] rhythm save failed', {
                index: index + 1,
                message: error?.message ?? String(error),
              });
            }
          }
        }
        const failures = rhythmResults.filter((result) => result.status === 'rejected');
        if (__DEV__) {
          if (__DEV__) console.log('[review-save] rhythm save failures count', failures.length);
        }
        if (failures.length > 0) {
          throw new Error(`${failures.length} rhythm${failures.length === 1 ? '' : 's'} could not be saved.`);
        }
        selectedRhythmDrafts.forEach((draft) => {
          const correction = buildCorrectionFromDraftChange({
            source: draftSource === 'attachment_dump' ? 'task_review' : 'brain_dump',
            originalDraft: draft,
            updatedDraft: draft,
          });
          if (correction) {
            void submitClassificationCorrection(correction);
          }
        });
      }
      const network = await NetInfo.fetch().catch(() => ({ isConnected: false }));
      if (__DEV__) {
        console.log('[brain-dump] save summary', {
          extractedTaskCount: drafts.length,
          selectedTaskCount: acceptedTasks.length,
          savedTaskCount: savedTaskDraftIds.size,
          duplicateSkippedCount: drafts.filter((draft) => draft.already_exists).length,
          selectedRhythmCount: acceptedRhythms.length,
          savedRhythmCount: savedRhythmDraftIds.size,
        });
      }
      if (draftSource === 'attachment_dump') {
        trackEvent('attachment_dump_submitted', {
          source: attachmentDraftSource ?? 'file',
          accepted_count: acceptedTasks.length + acceptedRhythms.length,
          accepted_task_count: acceptedTasks.length,
          accepted_rhythm_count: acceptedRhythms.length,
          rejected_count: rejectedCount,
        });
      } else {
        trackEvent('brain_dump_submitted', {
          task_count: drafts.length,
          rhythm_count: rhythmDrafts.length,
          accepted_count: acceptedTasks.length,
          accepted_task_count: acceptedTasks.length,
          accepted_rhythm_count: acceptedRhythms.length,
          rejected_count: rejectedCount,
          used_ai: routeUsedAi,
          used_voice: routeUsedVoice,
        });
      }
      void trackBehavioralEvent('brain_dump_submitted', {
        userId: user.id,
        source: draftSource,
        metadata: {
          accepted_task_count: acceptedTasks.length,
          accepted_rhythm_count: acceptedRhythms.length,
          used_ai: Boolean(routeUsedAi),
          used_voice: Boolean(routeUsedVoice),
        },
      });
      await clearPendingExternalIntake().catch(() => {});
      if (network.isConnected) {
        router.replace('/(app)');
      } else {
        setMessage("Saved on this device. Will sync when you're online.");
        setTimeout(() => router.replace('/(app)'), 700);
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] save failed:', error?.message ?? error);
      }
      if (savedTaskDraftIds.size > 0 || savedRhythmDraftIds.size > 0) {
        setDrafts((items) => items.filter((item) => !savedTaskDraftIds.has(item.id)));
        setRhythmDrafts((items) => items.filter((item) => !savedRhythmDraftIds.has(item.id)));
        setMessage('Some items were added. Try saving the rest again.');
      } else {
        setMessage('Could not save on this device. Try again.');
      }
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={stylesThemed.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={stylesThemed.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={stylesThemed.header}>
          <Text style={stylesThemed.wordmark}>DROME</Text>
          <Pressable
            accessibilityLabel="Close brain dump"
            hitSlop={12}
            style={stylesThemed.iconButton}
            onPress={() => router.back()}>
            <Feather name="x" size={18} color={UI.text} />
          </Pressable>
        </View>

        <View style={stylesThemed.hero}>
          <Text style={stylesThemed.title}>Dump it all.{'\n'}DROME will organize it.</Text>
          <Text style={stylesThemed.subtext}>
            Dump everything. DROME will pull out the next steps.
          </Text>
        </View>

        <CoachMarkTour
          tourKey="brain_dump"
          steps={[
            {
              targetLabel: 'Brain Dump box',
              title: 'Dump the mess.',
              body: 'Write messy thoughts here. DROME pulls out tasks and rhythms you can act on.',
              placement: 'center',
            },
            {
              targetLabel: 'Process button',
              title: 'Let DROME sort it.',
              body: 'Tap this after writing. DROME will turn the dump into clean next steps.',
              placement: 'bottom',
            },
            {
              targetLabel: 'Review screen',
              title: 'You stay in control.',
              body: 'Review what DROME found before saving anything.',
              placement: 'center',
            },
          ]}
        />

        <View style={stylesThemed.dumpCard}>
          <TextInput
            ref={inputRef}
            value={dumpText}
            onChangeText={(value) => {
              if (__DEV__) console.log('[brain-dump-input] changed', { textLength: value?.length || 0 });
              setDumpText(value.slice(0, MAX_DUMP_LENGTH));
            }}
            placeholder="Type tasks, reminders, worries, ideas - no need to organize it."
            placeholderTextColor="rgba(244, 247, 255, 0.36)"
            multiline
            editable={!isProcessing && !isSaving}
            style={stylesThemed.input}
          />
          <View style={stylesThemed.dumpFooter}>
            <View style={stylesThemed.iconRow}>
              <Pressable
                accessibilityLabel="Voice Dump"
                style={stylesThemed.softIcon}
                onPress={openVoiceDump}
                disabled={isProcessing || isSaving}>
                <Feather name="mic" size={15} color={UI.muted} />
              </Pressable>
              <Pressable
                accessibilityLabel="Camera Dump"
                style={stylesThemed.softIcon}
                onPress={openCameraDump}
                disabled={isProcessing || isSaving || isPickerActive}>
                <Feather name="camera" size={15} color={UI.muted} />
              </Pressable>
              <Pressable
                accessibilityLabel="Attachment Dump"
                style={stylesThemed.softIcon}
                onPress={openAttachmentOptions}
                disabled={isProcessing || isSaving || isPickerActive}>
                <Feather name="paperclip" size={15} color={UI.muted} />
              </Pressable>
            </View>
            <Text style={stylesThemed.count}>
              {dumpText.length}/{MAX_DUMP_LENGTH}
            </Text>
          </View>
        </View>

        <View style={stylesThemed.secondaryRow}>
          <Pressable
            style={stylesThemed.secondaryButton}
            onPress={() => {
              setDumpText('');
              setDrafts([]);
              setRhythmDrafts([]);
              setDraftSource('brain_dump');
              setAttachmentDraftSource(null);
              setRouteUsedAi(false);
              setRhythmReviewError(null);
              setTaskReviewError(null);
              setRhythmReviewErrorId(null);
              setTaskReviewErrorId(null);
              setAttachmentEmptyState(false);
              setMode('input');
              setMessage(null);
              void clearPendingExternalIntake().catch(() => {});
              inputRef.current?.focus();
            }}
            disabled={isProcessing || isSaving}>
            <Text style={stylesThemed.secondaryText}>Clear</Text>
          </Pressable>
          {mode === 'input' && dumpText.trim() ? (
            <Pressable
              style={stylesThemed.secondaryButton}
              onPress={sendToQuickCapture}
              disabled={isProcessing || isSaving}>
              <Text style={stylesThemed.secondaryText}>Use Quick Capture</Text>
            </Pressable>
          ) : null}
          {mode === 'review' ? (
            <Pressable
              style={stylesThemed.secondaryButton}
              onPress={() => {
                setMode('input');
                setMessage(null);
                setTaskReviewError(null);
                setRhythmReviewError(null);
                setTaskReviewErrorId(null);
                setRhythmReviewErrorId(null);
              }}
              disabled={isProcessing || isSaving}>
              <Text style={stylesThemed.secondaryText}>Edit dump</Text>
            </Pressable>
          ) : null}
        </View>

        {mode === 'review' ? (
          drafts.length > 0 || rhythmDrafts.length > 0 ? (
            <>
              <View style={stylesThemed.sectionHeader}>
                <Text style={stylesThemed.sectionTitle}>
                  {selectedTaskCount} tasks, {selectedRhythmCount} rhythms ready
                </Text>
                <Pressable hitSlop={8} onPress={addManualDraft}>
                  <Text style={stylesThemed.sectionLink}>Add one</Text>
                </Pressable>
              </View>
              <Text style={stylesThemed.metaText}>Review what DROME found.</Text>
              {drafts.length > 0 ? <Text style={stylesThemed.metaText}>Tasks found</Text> : null}
              {drafts.map((draft) => (
                <View key={draft.id} style={stylesThemed.draftCard}>
                  <View style={stylesThemed.draftTop}>
                    <Pressable
                      accessibilityLabel={draft.selected ? 'Unselect task' : 'Select task'}
                      style={[stylesThemed.check, draft.selected && stylesThemed.checkOn]}
                      disabled={draft.already_exists}
                      onPress={() => updateDraft(draft.id, { selected: !draft.selected })}>
                      {draft.selected ? <Feather name="check" size={13} color="#FFFFFF" /> : null}
                    </Pressable>
                    <Pressable
                      style={stylesThemed.cardTitleWrap}
                      onPress={() => updateDraft(draft.id, { expanded: !draft.expanded })}>
                      <Text style={stylesThemed.cardTitleText} numberOfLines={2}>
                        {draft.title || 'Task title'}
                      </Text>
                    </Pressable>
                    <Pressable hitSlop={10} onPress={() => updateDraft(draft.id, { expanded: !draft.expanded })}>
                      <Feather name={draft.expanded ? 'chevron-up' : 'chevron-down'} size={16} color={UI.muted} />
                    </Pressable>
                    <Pressable hitSlop={10} onPress={() => removeDraft(draft.id)}>
                      <Feather name="trash-2" size={16} color={UI.muted} />
                    </Pressable>
                  </View>
                  <View style={stylesThemed.summaryRow}>
                    {summaryPillValues([
                      draft.category,
                      draft.importance === 'critical' ? 'high' : draft.importance === 'a_lot' ? 'medium' : 'low',
                      draft.estimated_minutes ? `${draft.estimated_minutes} min` : null,
                      draft.due_date ? formatDateInput(draft.due_date) : null,
                      draft.due_time,
                      draft.preferred_time && draft.preferred_time !== 'anytime' ? draft.preferred_time : null,
                      draft.is_actionable === false ? 'Needs next step' : null,
                    ]).map((value, index) => (
                      <Text key={`${draft.id}-summary-${value}-${index}`} style={stylesThemed.summaryPill}>{value}</Text>
                    ))}
                  </View>
                  {draft.already_exists ? (
                    <Text style={stylesThemed.duplicateText}>Already in DROME</Text>
                  ) : null}
                  {!draft.expanded ? null : (
                    <>
                  <TextInput
                    value={draft.title}
                    onChangeText={(title) => updateDraft(draft.id, { title })}
                    placeholder="Task title"
                    placeholderTextColor={UI.faint}
                    style={[stylesThemed.draftInput, { marginTop: 10 }]}
                  />
                  <View style={stylesThemed.pillRow}>
                    {CATEGORIES.map((category) => {
                      const active = draft.category === category;
                      return (
                        <Pressable
                          key={category}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() => updateDraft(draft.id, { category })}>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {category}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={stylesThemed.pillRow}>
                    {IMPORTANCE.map((item) => {
                      const active = draft.importance === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() =>
                            updateDraft(draft.id, {
                              importance: item.value,
                              difficulty: item.difficulty,
                            })
                          }>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {item.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text style={stylesThemed.rhythmFieldLabel}>Estimated duration</Text>
                  <View style={stylesThemed.pillRow}>
                    {DURATION_OPTIONS.map((option) => {
                      const active = normalizeDurationOption(draft.estimated_minutes) === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() =>
                            updateDraft(draft.id, {
                              estimated_minutes: option.value === 'custom' ? draft.estimated_minutes : option.value,
                              duration_option: option.value,
                            })
                          }>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {option.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  {draft.duration_option === 'custom' ||
                  normalizeDurationOption(draft.estimated_minutes) === 'custom' ? (
                    <TextInput
                      value={draft.estimated_minutes ? String(draft.estimated_minutes) : ''}
                      onChangeText={(value) =>
                        updateDraft(draft.id, {
                          estimated_minutes: Number(value.replace(/[^0-9]/g, '')) || null,
                          duration_option: 'custom',
                        })
                      }
                      placeholder="Minutes"
                      placeholderTextColor={UI.faint}
                      keyboardType="number-pad"
                      style={[stylesThemed.draftInput, stylesThemed.compactInput]}
                    />
                  ) : null}

                  <Text style={stylesThemed.rhythmFieldLabel}>Preferred time</Text>
                  <View style={stylesThemed.pillRow}>
                    {RHYTHM_TIMES.map((time) => {
                      const active = draft.preferred_time === time;
                      return (
                        <Pressable
                          key={time}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() => updateDraft(draft.id, { preferred_time: time })}>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {time}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Text style={stylesThemed.rhythmFieldLabel}>Due date</Text>
                  <View style={stylesThemed.pillRow}>
                    {TASK_DATE_OPTIONS.map((option) => {
                      const active =
                        option.value === 'custom'
                          ? draft.show_custom_date
                          : (draft.due_date ?? null) === option.value && !draft.show_custom_date;
                      return (
                        <Pressable
                          key={option.label}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() =>
                            option.value === 'custom'
                              ? updateDraft(draft.id, { show_custom_date: true, due_date: draft.due_date ?? '' })
                              : updateDraft(draft.id, {
                                  due_date: option.value,
                                  due_time: option.value ? draft.due_time : null,
                                  show_custom_date: false,
                                })
                          }>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {option.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Pressable style={stylesThemed.rhythmEditButton} onPress={() => openTaskDraftDatePicker(draft)}>
                    <Text style={stylesThemed.rhythmEditText}>
                      {draft.due_date ? `Pick date: ${formatDateInput(draft.due_date)}` : 'Pick date'}
                    </Text>
                  </Pressable>
                  {draft.show_custom_date ? (
                    <TextInput
                      value={draft.due_date ?? ''}
                      onChangeText={(value) =>
                        updateDraft(draft.id, {
                          due_date: value.replace(/[^0-9-]/g, '').slice(0, 10),
                          show_custom_date: true,
                        })
                      }
                      placeholder="YYYY-MM-DD"
                      placeholderTextColor={UI.faint}
                      keyboardType="numbers-and-punctuation"
                      style={[stylesThemed.draftInput, stylesThemed.compactInput]}
                    />
                  ) : null}

                  <Text style={stylesThemed.rhythmFieldLabel}>Exact time</Text>
                  <Pressable style={stylesThemed.rhythmEditButton} onPress={() => openTaskDraftTimePicker(draft)}>
                    <Text style={stylesThemed.rhythmEditText}>
                      {draft.due_time ? `Pick time: ${draft.due_time}` : 'Pick exact time'}
                    </Text>
                  </Pressable>
                  {draft.show_time_fallback ? (
                    <TextInput
                      value={draft.due_time ?? ''}
                      onChangeText={(value) =>
                        updateDraft(draft.id, {
                          due_time: formatTimeInput(value),
                        })
                      }
                      placeholder="HH:MM"
                      placeholderTextColor={UI.faint}
                      keyboardType="numbers-and-punctuation"
                      style={[stylesThemed.draftInput, stylesThemed.compactInput]}
                    />
                  ) : null}
                  {taskReviewError &&
                  draft.selected &&
                  taskReviewErrorId === draft.id &&
                  (!draft.title.trim() ||
                    (draft.due_date &&
                      (!isValidDateString(formatDateInput(draft.due_date)) ||
                        isPastDate(formatDateInput(draft.due_date)))) ||
                    (draft.due_time &&
                      (!isValidTimeString(draft.due_time) ||
                        !draft.due_date ||
                        isPastDateTime(draft.due_date, draft.due_time)))) ? (
                    <Text style={stylesThemed.inlineError}>{taskReviewError}</Text>
                  ) : null}
                  <Pressable style={stylesThemed.rhythmEditButton} onPress={() => moveTaskToRhythm(draft.id)}>
                    <Text style={stylesThemed.rhythmEditText}>Move to Rhythms</Text>
                  </Pressable>
                    </>
                  )}
                </View>
              ))}
              {rhythmDrafts.length > 0 ? <Text style={stylesThemed.metaText}>Rhythms found</Text> : null}
              {rhythmDrafts.map((draft) => (
                <View key={draft.id} style={stylesThemed.draftCard}>
                  <View style={stylesThemed.draftTop}>
                    <Pressable
                      accessibilityLabel={draft.selected ? 'Unselect rhythm' : 'Select rhythm'}
                      style={[stylesThemed.check, draft.selected && stylesThemed.checkOn]}
                      disabled={draft.already_exists}
                      onPress={() => updateRhythmDraft(draft.id, { selected: !draft.selected })}>
                      {draft.selected ? <Feather name="check" size={13} color="#FFFFFF" /> : null}
                    </Pressable>
                    <Pressable
                      style={stylesThemed.cardTitleWrap}
                      onPress={() => updateRhythmDraft(draft.id, { expanded: !draft.expanded })}>
                      <Text style={stylesThemed.cardTitleText} numberOfLines={2}>
                        {draft.title || 'Rhythm title'}
                      </Text>
                    </Pressable>
                    <Pressable hitSlop={10} onPress={() => updateRhythmDraft(draft.id, { expanded: !draft.expanded })}>
                      <Feather name={draft.expanded ? 'chevron-up' : 'chevron-down'} size={16} color={UI.muted} />
                    </Pressable>
                    <Pressable hitSlop={10} onPress={() => removeRhythmDraft(draft.id)}>
                      <Feather name="trash-2" size={16} color={UI.muted} />
                    </Pressable>
                  </View>
                  <View style={stylesThemed.summaryRow}>
                    {summaryPillValues(rhythmMeta(draft).split(' • ')).map((value, index) => (
                      <Text key={`${draft.id}-summary-${value}-${index}`} style={stylesThemed.summaryPill}>{value}</Text>
                    ))}
                  </View>
                  {draft.already_exists ? (
                    <Text style={stylesThemed.duplicateText}>Already in DROME</Text>
                  ) : null}
                  {draft.needs_editing ? (
                    <Text style={stylesThemed.metaText}>Pick how often this should repeat.</Text>
                  ) : null}
                  {rhythmReviewError &&
                  draft.selected &&
                  rhythmReviewErrorId === draft.id &&
                  ((draft.frequency === 'weekly' &&
                    draft.scheduling_style === 'fixed' &&
                    (!Array.isArray(draft.fixed_days) || draft.fixed_days.length === 0)) ||
                    (draft.scheduled_time && !isValidTime(draft.scheduled_time)) ||
                    !draft.title.trim()) ? (
                    <Text style={stylesThemed.inlineError}>{rhythmReviewError}</Text>
                  ) : null}
                  <Pressable
                    style={stylesThemed.rhythmEditButton}
                    onPress={() => updateRhythmDraft(draft.id, { expanded: !draft.expanded })}>
                    <Text style={stylesThemed.rhythmEditText}>
                      {draft.expanded ? 'Done editing' : 'Edit rhythm'}
                    </Text>
                  </Pressable>
                  <Pressable style={stylesThemed.rhythmEditButton} onPress={() => moveRhythmToTask(draft.id)}>
                    <Text style={stylesThemed.rhythmEditText}>Move to Tasks</Text>
                  </Pressable>
                  {draft.expanded ? (
                    <View style={stylesThemed.rhythmEditor}>
                      <TextInput
                        value={draft.title}
                        onChangeText={(title) => updateRhythmDraft(draft.id, { title })}
                        placeholder="Rhythm title"
                        placeholderTextColor={UI.faint}
                        style={stylesThemed.draftInput}
                      />
                      <Text style={stylesThemed.rhythmFieldLabel}>Frequency</Text>
                      <View style={stylesThemed.pillRow}>
                        {RHYTHM_FREQUENCIES.map((frequency) => {
                          const active = draft.frequency === frequency;
                          return (
                            <Pressable
                              key={frequency}
                              style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                              onPress={() =>
                                updateRhythmDraft(draft.id, {
                                  frequency,
                                  fixed_days:
                                    frequency === 'weekly'
                                      ? Array.isArray(draft.fixed_days)
                                        ? draft.fixed_days
                                        : []
                                      : draft.fixed_days,
                                })
                              }>
                              <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                {frequency}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      <Text style={stylesThemed.rhythmFieldLabel}>Scheduling style</Text>
                      <View style={stylesThemed.pillRow}>
                        {RHYTHM_STYLES.map((style) => {
                          const active = draft.scheduling_style === style.value;
                          return (
                            <Pressable
                              key={style.value}
                              style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                              onPress={() =>
                                updateRhythmDraft(draft.id, {
                                  scheduling_style: style.value,
                                  fixed_days:
                                    style.value === 'fixed' && draft.frequency === 'weekly'
                                      ? Array.isArray(draft.fixed_days)
                                        ? draft.fixed_days
                                        : []
                                      : draft.fixed_days,
                                })
                              }>
                              <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                {style.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      {draft.frequency === 'weekly' && draft.scheduling_style === 'fixed' ? (
                        <>
                          <Text style={stylesThemed.rhythmFieldLabel}>Days</Text>
                          <View style={stylesThemed.pillRow}>
                            {WEEKDAYS.map((day) => {
                              const active = Array.isArray(draft.fixed_days) && draft.fixed_days.includes(day.value);
                              return (
                                <Pressable
                                  key={day.value}
                                  style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                                  onPress={() => toggleRhythmDay(draft.id, day.value)}>
                                  <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                    {day.label}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </>
                      ) : null}

                      {draft.scheduling_style !== 'fixed' &&
                      (draft.target_frequency_count || draft.target_frequency_unit) ? (
                        <>
                          <Text style={stylesThemed.rhythmFieldLabel}>Flexible target</Text>
                          <View style={stylesThemed.pillRow}>
                            {[1, 2, 3, 4, 5].map((count) => {
                              const active = Number(draft.target_frequency_count ?? 1) === count;
                              return (
                                <Pressable
                                  key={count}
                                  style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                                  onPress={() =>
                                    updateRhythmDraft(draft.id, {
                                      target_frequency_count: count,
                                      target_frequency_unit:
                                        draft.target_frequency_unit ?? (draft.frequency === 'monthly' ? 'month' : 'week'),
                                    })
                                  }>
                                  <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                    {count}x
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                          <Text style={stylesThemed.metaText}>
                            Per {draft.target_frequency_unit ?? (draft.frequency === 'monthly' ? 'month' : 'week')}
                          </Text>
                        </>
                      ) : null}

                      <Text style={stylesThemed.rhythmFieldLabel}>Preferred time</Text>
                      <View style={stylesThemed.pillRow}>
                        {RHYTHM_TIMES.map((time) => {
                          const active = draft.preferred_time === time && !draft.show_exact_time;
                          return (
                            <Pressable
                              key={time}
                              style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                              onPress={() =>
                                updateRhythmDraft(draft.id, {
                                  preferred_time: time,
                                  show_exact_time: false,
                                  scheduled_time: null,
                                })
                              }>
                              <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                {time}
                              </Text>
                            </Pressable>
                          );
                        })}
                        <Pressable
                          style={[
                            stylesThemed.pill,
                            (draft.show_exact_time || draft.scheduled_time) && stylesThemed.pillOn,
                          ]}
                          onPress={() => updateRhythmDraft(draft.id, { show_exact_time: true })}>
                          <Text
                            style={[
                              stylesThemed.pillText,
                              (draft.show_exact_time || draft.scheduled_time) && stylesThemed.pillTextOn,
                            ]}>
                            Exact time
                          </Text>
                        </Pressable>
                      </View>
                      {draft.show_exact_time || draft.scheduled_time ? (
                        <>
                          <Pressable
                            style={stylesThemed.rhythmEditButton}
                            onPress={() => openRhythmDraftTimePicker(draft)}>
                            <Text style={stylesThemed.rhythmEditText}>
                              {draft.scheduled_time ? `Pick time: ${draft.scheduled_time}` : 'Pick exact time'}
                            </Text>
                          </Pressable>
                          {draft.show_time_fallback ? (
                            <TextInput
                              value={draft.scheduled_time ?? ''}
                              onChangeText={(value) =>
                                updateRhythmDraft(draft.id, {
                                  scheduled_time: value.replace(/[^0-9:]/g, '').slice(0, 5),
                                  show_exact_time: true,
                                })
                              }
                              placeholder="HH:MM"
                              placeholderTextColor={UI.faint}
                              keyboardType="numbers-and-punctuation"
                              style={[stylesThemed.draftInput, stylesThemed.compactInput]}
                            />
                          ) : null}
                          {draft.scheduled_time && !isValidTime(draft.scheduled_time) ? (
                            <Text style={stylesThemed.inlineError}>Use HH:MM for exact time.</Text>
                          ) : null}
                        </>
                      ) : null}

                      <Text style={stylesThemed.rhythmFieldLabel}>Estimated duration</Text>
                      <View style={stylesThemed.pillRow}>
                        {DURATION_OPTIONS.map((option) => {
                          const active = normalizeDurationOption(draft.estimated_minutes) === option.value;
                          return (
                            <Pressable
                              key={option.value}
                              style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                              onPress={() =>
                                updateRhythmDraft(draft.id, {
                                  estimated_minutes: option.value === 'custom' ? draft.estimated_minutes : option.value,
                                  duration_option: option.value,
                                })
                              }>
                              <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                                {option.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      {draft.duration_option === 'custom' ||
                      normalizeDurationOption(draft.estimated_minutes) === 'custom' ? (
                        <TextInput
                          value={draft.estimated_minutes ? String(draft.estimated_minutes) : ''}
                          onChangeText={(value) =>
                            updateRhythmDraft(draft.id, {
                              estimated_minutes: Number(value.replace(/[^0-9]/g, '')) || null,
                              duration_option: 'custom',
                            })
                          }
                          placeholder="Minutes"
                          placeholderTextColor={UI.faint}
                          keyboardType="number-pad"
                          style={[stylesThemed.draftInput, stylesThemed.compactInput]}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ))}
            </>
          ) : (
            <View style={stylesThemed.emptyPanel}>
              <Text style={stylesThemed.emptyText}>
                {attachmentEmptyState
                  ? "I couldn't find a clear task in this."
                  : "I couldn't find a clear task yet."}
              </Text>
              {attachmentEmptyState ? (
                <Text style={[stylesThemed.metaText, { marginBottom: 12 }]}>
                  Try a screenshot, note, timetable, assignment brief, or list with clear actions.
                </Text>
              ) : null}
              <View style={stylesThemed.secondaryRow}>
                <Pressable style={stylesThemed.secondaryButton} onPress={addManualDraft}>
                  <Text style={stylesThemed.secondaryText}>Add one manually</Text>
                </Pressable>
                <Pressable
                  style={stylesThemed.secondaryButton}
                  onPress={() => {
                    if (attachmentEmptyState) {
                      setShowAttachmentSheet(true);
                    } else {
                      setMode('input');
                    }
                  }}>
                  <Text style={stylesThemed.secondaryText}>
                    {attachmentEmptyState ? 'Try another file' : 'Edit dump'}
                  </Text>
                </Pressable>
                {attachmentEmptyState ? (
                  <Pressable style={stylesThemed.secondaryButton} onPress={() => setMode('input')}>
                    <Text style={stylesThemed.secondaryText}>Type it instead</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          )
        ) : null}

        <Text style={stylesThemed.message}>{message ?? ' '}</Text>
        {permissionMessage ? (
          <View style={stylesThemed.emptyPanel}>
            <Text style={stylesThemed.emptyText}>{permissionMessage}</Text>
            <Pressable style={stylesThemed.secondaryButton} onPress={() => Linking.openSettings?.()}>
              <Text style={stylesThemed.secondaryText}>Open Settings</Text>
            </Pressable>
          </View>
        ) : null}

        <Pressable
          style={[
            stylesThemed.primary,
            (mode === 'review' ? !canSave : !canProcess) && stylesThemed.primaryDisabled,
          ]}
          onPress={mode === 'review' ? saveAcceptedItems : () => processDump()}
          disabled={mode === 'review' ? !canSave : !canProcess}>
          {isProcessing || isSaving ? (
            <View style={stylesThemed.primaryContent}>
              <ActivityIndicator color="#08111F" />
              <Text style={stylesThemed.primaryText}>
                {isProcessing ? 'Reading your dump...' : 'Adding items...'}
              </Text>
            </View>
          ) : (
            <View style={stylesThemed.primaryContent}>
              <Text style={stylesThemed.primaryText}>
                {mode === 'review' ? saveLabel : 'Process dump'}
              </Text>
              <MaterialCommunityIcons name="creation" size={18} color="#08111F" />
            </View>
          )}
        </Pressable>
      </ScrollView>
      <Modal
        animationType="slide"
        transparent
        visible={showAttachmentSheet}
        onRequestClose={() => setShowAttachmentSheet(false)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <Text style={stylesThemed.sheetTitle}>Attachment Dump</Text>
            <Text style={stylesThemed.sheetCopy}>
              Choose a photo, screenshot, or file for DROME to analyze.
            </Text>
            <Pressable
              style={stylesThemed.sheetOption}
              disabled={isPickerActive}
              onPress={() => openAttachmentPicker('photo')}>
              <Feather name="image" size={16} color={UI.blue2} />
              <Text style={stylesThemed.sheetOptionText}>Choose photo</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.sheetOption}
              disabled={isPickerActive}
              onPress={() => openAttachmentPicker('file')}>
              <Feather name="paperclip" size={16} color={UI.blue2} />
              <Text style={stylesThemed.sheetOptionText}>Choose file</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.secondaryButton}
              onPress={() => setShowAttachmentSheet(false)}>
              <Text style={stylesThemed.secondaryText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(selectedAttachment)}
        onRequestClose={() => setSelectedAttachment(null)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <Text style={stylesThemed.sheetTitle}>Ready to analyze?</Text>
            {selectedAttachment?.type === 'image' ? (
              <Image
                source={{ uri: selectedAttachment.uri }}
                resizeMode="cover"
                style={stylesThemed.previewImage}
              />
            ) : (
              <View style={stylesThemed.filePreview}>
                <Feather name="file-text" size={24} color={UI.blue2} />
                <Text style={stylesThemed.fileName}>{selectedAttachment?.name}</Text>
              </View>
            )}
            <View style={stylesThemed.premiumActions}>
              <Pressable
                style={stylesThemed.secondaryButton}
                disabled={isAnalyzingAttachment}
                onPress={() => {
                  if (selectedAttachment?.source === 'camera') {
                    setSelectedAttachment(null);
                    void openCameraDump();
                  } else {
                    setSelectedAttachment(null);
                  }
                }}>
                <Text style={stylesThemed.secondaryText}>
                  {selectedAttachment?.source === 'camera' ? 'Retake' : 'Cancel'}
                </Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.secondaryButton, { backgroundColor: UI.cta }]}
                disabled={isAnalyzingAttachment}
                onPress={analyzeSelectedAttachment}>
                {isAnalyzingAttachment ? (
                  <ActivityIndicator color="#08111F" />
                ) : (
                  <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Analyze</Text>
                )}
              </Pressable>
            </View>
            {selectedAttachment?.source === 'camera' ? (
              <Pressable
                style={[stylesThemed.secondaryButton, { marginTop: 10 }]}
                disabled={isAnalyzingAttachment}
                onPress={() => setSelectedAttachment(null)}>
                <Text style={stylesThemed.secondaryText}>Cancel</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(premiumGate)}
        onRequestClose={() => setPremiumGate(null)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <View style={stylesThemed.premiumIcon}>
              <MaterialCommunityIcons
                name={premiumGate?.icon ?? 'star-four-points'}
                size={20}
                color={UI.blue2}
              />
            </View>
            <Text style={stylesThemed.premiumTitle}>{premiumGate?.title}</Text>
            <Text style={stylesThemed.premiumCopy}>{premiumGate?.copy}</Text>
            <View style={stylesThemed.premiumActions}>
              <Pressable
                style={stylesThemed.secondaryButton}
                onPress={() => setPremiumGate(null)}>
                <Text style={stylesThemed.secondaryText}>Maybe later</Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.secondaryButton, { backgroundColor: UI.cta }]}
                onPress={() => {
                  const triggerReason = premiumGate?.triggerReason ?? 'premium_feature';
                  setPremiumGate(null);
                  router.push({ pathname: '/paywall', params: { trigger_reason: triggerReason } });
                }}>
                <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Upgrade</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <VoiceInputSheet
        visible={showVoiceSheet}
        onClose={() => setShowVoiceSheet(false)}
        userId={user?.id}
        isPremiumUser
        onUseTranscript={(transcript) => {
          setDumpText((current) => `${current}${current.trim() ? '\n' : ''}${transcript}`.slice(0, MAX_DUMP_LENGTH));
          setMode('input');
          void processDump(transcript, { usedVoice: true });
        }}
      />
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(taskDatePickerId)}
        onRequestClose={closeReviewPicker}>
        <Pressable style={stylesThemed.premiumBackdrop} onPress={closeReviewPicker}>
          <Pressable style={stylesThemed.premiumSheet} onPress={(event) => event.stopPropagation()}>
            <Text style={stylesThemed.sheetTitle}>Pick a date</Text>
            <DateTimePicker
              value={dateDraftAsDate(pickerDraft)}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'calendar'}
              minimumDate={new Date(`${getTodayDateString()}T00:00:00`)}
              themeVariant="dark"
              onChange={(event, selectedDate) => {
                if (event.type === 'dismissed') return;
                if (selectedDate) setPickerDraft(formatDateInput(selectedDate));
              }}
            />
            {pickerError ? <Text style={stylesThemed.inlineError}>{pickerError}</Text> : null}
            <TextInput
              value={pickerDraft}
              onChangeText={(value) => {
                setPickerDraft(value.replace(/[^0-9-]/g, '').slice(0, 10));
                setPickerError(null);
              }}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={UI.faint}
              keyboardType="numbers-and-punctuation"
              style={[stylesThemed.draftInput, stylesThemed.compactInput]}
            />
            <Pressable
              style={[stylesThemed.secondaryButton, { marginTop: 12, backgroundColor: UI.cta }]}
              onPress={() => {
                if (!isValidDateString(pickerDraft)) {
                  setPickerError('Use YYYY-MM-DD.');
                  return;
                }
                if (isPastDate(pickerDraft)) {
                  setPickerError('Pick today or a future date.');
                  return;
                }
                updateDraft(taskDatePickerId, {
                  due_date: normalizeTaskDueDate(pickerDraft),
                  show_custom_date: false,
                });
                closeReviewPicker();
              }}>
              <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Use date</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(taskTimePickerId || rhythmTimePickerId)}
        onRequestClose={closeReviewPicker}>
        <Pressable style={stylesThemed.premiumBackdrop} onPress={closeReviewPicker}>
          <Pressable style={stylesThemed.premiumSheet} onPress={(event) => event.stopPropagation()}>
            <Text style={stylesThemed.sheetTitle}>Pick a time</Text>
            <DateTimePicker
              value={timeDraftAsDate(pickerDraft)}
              mode="time"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              is24Hour
              themeVariant="dark"
              onChange={(event, selectedDate) => {
                if (event.type === 'dismissed') return;
                if (selectedDate) {
                  setPickerDraft(
                    `${String(selectedDate.getHours()).padStart(2, '0')}:${String(
                      selectedDate.getMinutes(),
                    ).padStart(2, '0')}`,
                  );
                }
              }}
            />
            {pickerError ? <Text style={stylesThemed.inlineError}>{pickerError}</Text> : null}
            <TextInput
              value={pickerDraft}
              onChangeText={(value) => {
                setPickerDraft(formatTimeInput(value));
                setPickerError(null);
              }}
              placeholder="HH:MM"
              placeholderTextColor={UI.faint}
              keyboardType="numbers-and-punctuation"
              style={[stylesThemed.draftInput, stylesThemed.compactInput]}
            />
            <Pressable
              style={[stylesThemed.secondaryButton, { marginTop: 12, backgroundColor: UI.cta }]}
              onPress={() => {
                if (!isValidTimeString(pickerDraft)) {
                  setPickerError('Use HH:MM.');
                  return;
                }
                if (taskTimePickerId) {
                  const draft = drafts.find((item) => item.id === taskTimePickerId);
                  if (!draft?.due_date) {
                    setPickerError('Pick a date before exact time.');
                    return;
                  }
                  if (isPastDateTime(draft.due_date, pickerDraft)) {
                    setPickerError('Pick a future time.');
                    return;
                  }
                  updateDraft(taskTimePickerId, { due_time: parseTimeInput(pickerDraft) });
                }
                if (rhythmTimePickerId) {
                  updateRhythmDraft(rhythmTimePickerId, {
                    scheduled_time: parseTimeInput(pickerDraft),
                    show_exact_time: true,
                    preferred_time: 'anytime',
                  });
                }
                closeReviewPicker();
              }}>
              <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Use time</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
  );
}
