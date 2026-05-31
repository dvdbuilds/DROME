import { Feather } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CoachMarkTour from '@/components/CoachMarkTour';
import { useAuth } from '@/utils/AuthContext';
import { trackEvent, trackRhythmCompleted, trackRhythmCreated } from '@/utils/analytics';
import { trackBehavioralEvent } from '@/utils/behavioralEvents';
import { routeNaturalInput } from '@/utils/naturalInputRouter';
import {
  archiveRhythm,
  completeRhythm,
  getPreferredTimeLabel,
  getRhythmDueKey,
  getRhythmTimingState,
  getRhythms,
  getUrgencyLevel,
  updateRhythm,
} from '@/utils/rhythmManager';
import { createRhythmFromDraft } from '@/utils/rhythmStore';
import { isPremium } from '@/utils/subscription';
import { trackWorkActivity } from '@/utils/workPeriods';
import { createTaskFromDraft } from '@/utils/taskStore';
import {
  ensureProgressForAllRhythms,
  progressForRhythm,
  updateRhythmProgressAfterCompletion,
} from '@/utils/rhythmProgress';
import { dedupeRhythmsById } from '@/utils/dedupe';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  card: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
};
const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
};
const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly', 'custom'];
const FILTERS = ['all', ...FREQUENCIES];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TIME_OPTIONS = ['morning', 'afternoon', 'evening', 'night', 'anytime'];
const DURATION_OPTIONS = [
  { label: '5 min', value: '5' },
  { label: '15 min', value: '15' },
  { label: '30 min', value: '30' },
  { label: '1 hour', value: '60' },
  { label: 'Custom', value: 'custom' },
];
const SCHEDULING_STYLES = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'flexible', label: 'Flexible' },
  { value: 'flexible_with_preferred_days', label: 'Flexible with preferred days' },
];
const TARGET_COUNTS = [1, 2, 3, 4];
const ICONS = {
  pulse: 'activity',
  lightning: 'zap',
  chevron: 'chevrons-up',
  number: 'hash',
};
const DEFAULT_FORM = {
  title: '',
  frequency: 'daily',
  scheduling_style: 'fixed',
  target_frequency_count: '1',
  scheduled_day: 1,
  scheduled_month_day: 1,
  scheduled_month: 1,
  fixed_days: [1],
  fixed_dates: [1],
  preferred_days: [],
  preferred_dates: [],
  custom_every: '2',
  custom_unit: 'days',
  preferred_time: 'morning',
  scheduled_time: '',
  auto_surface: true,
  needs_breakdown: false,
  micro_steps: [''],
  streak_icon: 'pulse',
  estimated_minutes: '',
  duration_option: '',
};

function isCompletedToday(rhythm) {
  if (rhythm.last_completed_due_key === getRhythmDueKey(rhythm)) {
    return true;
  }

  if (!rhythm.last_completed_at) return false;
  const done = new Date(rhythm.last_completed_at);
  const today = new Date();
  return (
    done.getFullYear() === today.getFullYear() &&
    done.getMonth() === today.getMonth() &&
    done.getDate() === today.getDate()
  );
}

function isDue(rhythm) {
  return rhythm.next_due_at ? new Date(rhythm.next_due_at).getTime() <= Date.now() : false;
}

function formatDue(rhythm) {
  if (!rhythm.next_due_at) return 'Not scheduled';
  const due = new Date(rhythm.next_due_at);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);

  const time = due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (due.toDateString() === today.toDateString()) return `Today - ${time}`;
  if (due.toDateString() === tomorrow.toDateString()) return `Tomorrow - ${time}`;
  return `${due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} - ${time}`;
}

function groupRhythms(rhythms, filter) {
  const visible = filter === 'all' ? rhythms : rhythms.filter((rhythm) => rhythm.frequency === filter);
  return FREQUENCIES.map((frequency) => ({
    frequency,
    data: visible.filter((rhythm) => rhythm.frequency === frequency),
  })).filter((group) => group.data.length > 0);
}

function rhythmRenderKey(rhythm, index = 0) {
  return `rhythm-${rhythm?.id ?? rhythm?.remote_id ?? rhythm?.local_id ?? index}`;
}

function warnIfDuplicateRhythmIds(rhythms = []) {
  if (!__DEV__) return;
  const seen = new Set();
  let duplicateCount = 0;
  for (const rhythm of rhythms) {
    const id = rhythm?.id ?? rhythm?.remote_id ?? rhythm?.local_id;
    if (!id) continue;
    if (seen.has(id)) duplicateCount += 1;
    seen.add(id);
  }
  if (duplicateCount > 0) {
    console.warn('[dedupe] duplicate rhythm ids still present', { count: duplicateCount });
  }
}

function SectionTitle({ children, stylesThemed }) {
  return <Text style={stylesThemed.sectionTitle}>{children}</Text>;
}

function asArray(value, fallback = []) {
  return Array.isArray(value) ? value : fallback;
}

function durationOptionFor(minutes) {
  const value = String(minutes ?? '');
  return DURATION_OPTIONS.some((option) => option.value === value && option.value !== 'custom')
    ? value
    : value
      ? 'custom'
      : '';
}

function consistencyLabel(progress) {
  return typeof progress?.consistency_rate_30d === 'number'
    ? `${Math.round(progress.consistency_rate_30d)}% consistency`
    : 'No signal yet';
}

function personalBestLabel(progress) {
  const count = Number(progress?.personal_best_count ?? 0);
  return `${count} ${count === 1 ? 'completion' : 'completions'}`;
}

export default function RhythmsScreen() {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [rhythms, setRhythms] = useState([]);
  const [rhythmProgress, setRhythmProgress] = useState([]);
  const [filter, setFilter] = useState('all');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [completingRhythmIds, setCompletingRhythmIds] = useState(() => new Set());
  const [editingRhythm, setEditingRhythm] = useState(null);
  const [form, setForm] = useState(DEFAULT_FORM);
  const [nlpText, setNlpText] = useState('');
  const [nlpMessage, setNlpMessage] = useState(null);
  const [nlpPreview, setNlpPreview] = useState(null);
  const [isPreviewingNlp, setIsPreviewingNlp] = useState(false);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
          paddingTop: Math.max(insets.top, 18) + 18,
        },
        header: {
          paddingHorizontal: 20,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 18,
        },
        title: {
          fontFamily: TYPE.sans,
          fontSize: 22,
          fontWeight: '500',
          color: UI.text,
        },
        iconButton: {
          width: 34,
          height: 34,
          borderRadius: 17,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        filterRow: {
          paddingHorizontal: 20,
          gap: 8,
          marginBottom: 18,
        },
        filterPill: {
          height: 28,
          paddingHorizontal: 14,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.07)',
        },
        filterPillActive: {
          backgroundColor: '#EDF4FF',
          borderColor: 'rgba(237, 244, 255, 0.8)',
        },
        filterText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.muted,
          textTransform: 'capitalize',
        },
        filterTextActive: {
          color: '#08111F',
          fontWeight: '600',
        },
        content: {
          paddingHorizontal: 20,
          paddingBottom: Math.max(insets.bottom, 10) + 104,
        },
        sectionTitle: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          fontWeight: '600',
          color: UI.muted,
          marginTop: 4,
          marginBottom: 10,
          textTransform: 'uppercase',
          letterSpacing: 0.4,
        },
        rhythmCard: {
          minHeight: 72,
          borderRadius: 14,
          padding: 12,
          marginBottom: 10,
          backgroundColor: UI.card,
          borderWidth: 1,
          borderColor: UI.border,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        },
        rhythmCardDue: {
          borderColor: 'rgba(104, 165, 255, 0.34)',
          shadowColor: UI.blue,
          shadowOpacity: 0.22,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 0 },
        },
        rhythmCardDone: {
          opacity: 0.55,
        },
        rhythmIcon: {
          width: 36,
          height: 36,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.07)',
        },
        rhythmBody: {
          flex: 1,
        },
        rhythmTitle: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 17,
          fontWeight: '600',
          color: UI.text,
          marginBottom: 3,
        },
        rhythmMeta: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 14,
          color: UI.faint,
        },
        progressBox: {
          alignItems: 'flex-end',
          minWidth: 76,
        },
        progressBadge: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          fontWeight: '600',
          color: UI.text,
          textAlign: 'right',
        },
        progressRate: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          color: UI.faint,
          textAlign: 'right',
          marginTop: 2,
        },
        progressPanel: {
          marginTop: 2,
          marginBottom: 14,
          padding: 12,
          borderRadius: 16,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        progressPanelTitle: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '700',
          color: UI.faint,
          marginBottom: 4,
          textTransform: 'uppercase',
        },
        progressPanelText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 17,
          color: UI.text,
          marginBottom: 3,
        },
        completeCircle: {
          width: 23,
          height: 23,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: 'rgba(244, 247, 255, 0.38)',
        },
        completeCircleDone: {
          backgroundColor: UI.blue,
          borderColor: UI.blue,
        },
        empty: {
          minHeight: 220,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 18,
          backgroundColor: UI.card,
          borderWidth: 1,
          borderColor: UI.border,
          padding: 22,
        },
        emptyTitle: {
          fontFamily: TYPE.sans,
          fontSize: 19,
          color: UI.text,
          marginBottom: 8,
        },
        emptyText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          color: UI.muted,
          textAlign: 'center',
          lineHeight: 18,
        },
        fab: {
          position: 'absolute',
          right: 20,
          bottom: Math.max(insets.bottom, 10) + 86,
          height: 46,
          paddingHorizontal: 16,
          borderRadius: 23,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          backgroundColor: '#EDF4FF',
          shadowColor: UI.blue,
          shadowOpacity: 0.26,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        fabText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          fontWeight: '600',
          color: '#08111F',
        },
        modalOverlay: {
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: 'rgba(0, 0, 0, 0.62)',
        },
        sheet: {
          maxHeight: '88%',
          paddingTop: 14,
          paddingHorizontal: 18,
          paddingBottom: Math.max(insets.bottom, 12) + 14,
          borderTopLeftRadius: 26,
          borderTopRightRadius: 26,
          backgroundColor: '#080B12',
          borderWidth: 1,
          borderColor: UI.border,
        },
        grabber: {
          alignSelf: 'center',
          width: 42,
          height: 4,
          borderRadius: 2,
          backgroundColor: 'rgba(255, 255, 255, 0.18)',
          marginBottom: 14,
        },
        sheetHeader: {
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 14,
        },
        sheetTitle: {
          fontFamily: TYPE.sans,
          fontSize: 18,
          fontWeight: '500',
          color: UI.text,
        },
        input: {
          minHeight: 48,
          borderRadius: 14,
          paddingHorizontal: 14,
          paddingVertical: 11,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
          color: UI.text,
          fontFamily: TYPE.sans,
          fontSize: 14,
          marginBottom: 14,
        },
        fieldLabel: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '600',
          color: UI.faint,
          marginBottom: 8,
          textTransform: 'uppercase',
        },
        chipRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 14,
        },
        chip: {
          minHeight: 32,
          paddingHorizontal: 12,
          borderRadius: 16,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.07)',
        },
        chipActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.22)',
          borderColor: 'rgba(104, 165, 255, 0.40)',
        },
        chipText: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
          textTransform: 'capitalize',
        },
        chipTextActive: {
          color: UI.text,
        },
        toggleRow: {
          minHeight: 46,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingVertical: 8,
        },
        toggleText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.text,
        },
        stepRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          marginBottom: 8,
        },
        stepInput: {
          flex: 1,
          marginBottom: 0,
        },
        saveButton: {
          height: 52,
          borderRadius: 26,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#EDF4FF',
          marginTop: 8,
        },
        saveText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '600',
          color: '#08111F',
        },
        saveError: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 16,
          color: UI.blue2,
          marginTop: 2,
          marginBottom: 10,
        },
        dangerZone: {
          marginTop: 18,
          paddingTop: 16,
          borderTopWidth: 1,
          borderTopColor: 'rgba(255, 255, 255, 0.07)',
        },
        dangerLabel: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          fontWeight: '600',
          color: 'rgba(244, 247, 255, 0.34)',
          textTransform: 'uppercase',
          marginBottom: 10,
        },
        deleteButton: {
          minHeight: 42,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.10)',
          backgroundColor: 'rgba(255, 255, 255, 0.025)',
        },
        deleteButtonText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          fontWeight: '500',
          color: 'rgba(244, 247, 255, 0.62)',
        },
        confirmOverlay: {
          ...StyleSheet.absoluteFillObject,
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 24,
          backgroundColor: 'rgba(0, 0, 0, 0.70)',
          zIndex: 20,
          elevation: 20,
        },
        confirmCard: {
          width: '100%',
          borderRadius: 22,
          padding: 20,
          backgroundColor: '#080B12',
          borderWidth: 1,
          borderColor: UI.border,
        },
        confirmTitle: {
          fontFamily: TYPE.sans,
          fontSize: 20,
          lineHeight: 25,
          fontWeight: '500',
          color: UI.text,
          marginBottom: 10,
        },
        confirmMessage: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
          marginBottom: 18,
        },
        confirmActions: {
          flexDirection: 'row',
          gap: 10,
        },
        confirmCancel: {
          flex: 1,
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
        },
        confirmDelete: {
          flex: 1,
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#EDF4FF',
        },
        confirmCancelText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.text,
        },
        confirmDeleteText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '600',
          color: '#08111F',
        },
      }),
    [insets],
  );

  const loadRhythms = useCallback(async ({ background = false } = {}) => {
    if (!user?.id) return;
    try {
      if (__DEV__) console.log('[rhythms-ui] refresh start');
      const rhythmItems = await getRhythms(user.id);
      const dedupedRhythms = dedupeRhythmsById(rhythmItems);
      warnIfDuplicateRhythmIds(dedupedRhythms);
      setRhythms((current) => {
        const preventedEmptyFlicker = current.length > 0 && dedupedRhythms.length === 0;
        if (__DEV__) {
          if (__DEV__) console.log('[rhythms-ui] prevented empty flicker', preventedEmptyFlicker);
        }
        return preventedEmptyFlicker ? current : dedupedRhythms;
      });
      ensureProgressForAllRhythms(user.id, dedupedRhythms)
        .then((progress) => {
          setRhythmProgress(progress);
          if (__DEV__) console.log('[rhythms-ui] refresh complete');
        })
        .catch((error) => {
          if (__DEV__) console.log('[rhythms-ui] refresh complete');
          if (__DEV__) console.warn('[rhythms-ui] progress refresh skipped:', error?.message ?? error);
        });
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] load failed:', error?.message ?? error);
    } finally {
      if (!background) {
        setIsLoading(false);
      }
    }
  }, [user?.id]);

  useFocusEffect(
    useCallback(() => {
      void loadRhythms();
    }, [loadRhythms]),
  );

  const dedupedRhythms = useMemo(() => {
    const items = dedupeRhythmsById(rhythms);
    warnIfDuplicateRhythmIds(items);
    return items;
  }, [rhythms]);
  const grouped = useMemo(() => groupRhythms(dedupedRhythms, filter), [dedupedRhythms, filter]);
  const editingProgress = editingRhythm ? progressForRhythm(rhythmProgress, editingRhythm) : null;
  const showInitialLoading = isLoading && dedupedRhythms.length === 0;

  if (__DEV__) {
    if (__DEV__) console.log('[rhythms-ui] render rhythm count', dedupedRhythms.length);
  }

  function resetEditSheetState() {
    setModalOpen(false);
    setConfirmDeleteOpen(false);
    setEditingRhythm(null);
    setForm(DEFAULT_FORM);
    setSaveError(null);
    setNlpText('');
    setNlpMessage(null);
    setNlpPreview(null);
    setIsPreviewingNlp(false);
    setIsSaving(false);
    setIsDeleting(false);
  }

  function openCreateModal() {
    setEditingRhythm(null);
    setForm(DEFAULT_FORM);
    setSaveError(null);
    setConfirmDeleteOpen(false);
    setNlpText('');
    setNlpMessage(null);
    setNlpPreview(null);
    setIsPreviewingNlp(false);
    setModalOpen(true);
    trackEvent('rhythm_nlp_opened');
  }

  function openEditModal(rhythm) {
    if (__DEV__) console.log('[rhythms-ui] tap rhythm');
    setEditingRhythm(rhythm);
    setSaveError(null);
    setConfirmDeleteOpen(false);
    setForm({
      title: rhythm.title ?? '',
      frequency: rhythm.frequency ?? 'daily',
      scheduling_style: rhythm.scheduling_style ?? 'fixed',
      target_frequency_count: String(rhythm.target_frequency_count ?? 1),
      scheduled_day: rhythm.scheduled_day ?? 1,
      scheduled_month_day: rhythm.scheduled_month_day ?? 1,
      scheduled_month: rhythm.scheduled_month ?? 1,
      fixed_days: asArray(rhythm.fixed_days, [rhythm.scheduled_day ?? 1]),
      fixed_dates: asArray(rhythm.fixed_dates, [rhythm.scheduled_month_day ?? 1]),
      preferred_days: asArray(rhythm.preferred_days),
      preferred_dates: asArray(rhythm.preferred_dates),
      custom_every: String(rhythm.custom_every ?? 2),
      custom_unit: rhythm.custom_unit ?? 'days',
      preferred_time: getPreferredTimeLabel(rhythm.preferred_time).toLowerCase(),
      scheduled_time: rhythm.scheduled_time ?? '',
      auto_surface: rhythm.auto_surface ?? true,
      needs_breakdown: rhythm.needs_breakdown ?? false,
      micro_steps: Array.isArray(rhythm.micro_steps) ? rhythm.micro_steps : [''],
      streak_icon: rhythm.streak_icon ?? 'pulse',
      estimated_minutes: rhythm.estimated_minutes ? String(rhythm.estimated_minutes) : '',
      duration_option: durationOptionFor(rhythm.estimated_minutes),
    });
    setModalOpen(true);
    if (__DEV__) console.log('[rhythms-ui] expanded id changed');
  }

  function setFormValue(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function applyParsedRhythmToForm(rhythm) {
    const fixedDays = asArray(rhythm.fixed_days);
    const fixedDates = asArray(rhythm.fixed_dates);
    setForm((current) => ({
      ...current,
      title: rhythm.title ?? current.title,
      frequency: rhythm.frequency ?? current.frequency,
      scheduling_style: rhythm.scheduling_style ?? current.scheduling_style,
      target_frequency_count: String(rhythm.target_frequency_count ?? current.target_frequency_count ?? 1),
      fixed_days: fixedDays.length ? fixedDays : current.fixed_days,
      fixed_dates: fixedDates.length ? fixedDates : current.fixed_dates,
      preferred_days: asArray(rhythm.preferred_days),
      preferred_dates: asArray(rhythm.preferred_dates),
      scheduled_day: fixedDays[0] ?? current.scheduled_day,
      scheduled_month_day: fixedDates[0] ?? current.scheduled_month_day,
      preferred_time: rhythm.preferred_time ?? current.preferred_time,
      scheduled_time: rhythm.scheduled_time ?? '',
      auto_surface: rhythm.auto_surface !== false,
      needs_breakdown: rhythm.needs_breakdown === true,
      estimated_minutes: rhythm.estimated_minutes ? String(rhythm.estimated_minutes) : '',
      duration_option: durationOptionFor(rhythm.estimated_minutes),
    }));
  }

  async function previewNaturalRhythm() {
    if (!nlpText.trim() || isPreviewingNlp) return;
    setIsPreviewingNlp(true);
    setNlpMessage('Reading that rhythm...');
    setNlpPreview(null);

    try {
      const premium = await isPremium(user?.id);
      const network = await NetInfo.fetch().catch(() => ({ isConnected: false }));
      const routed = await routeNaturalInput(nlpText, 'rhythm_nlp', {
        userId: user?.id,
        isPremium: premium,
        isOnline: Boolean(network.isConnected),
      });

      trackEvent('rhythm_nlp_previewed', {
        detected_count: routed.rhythms.length,
        had_ambiguity: routed.needs_clarification || routed.input_type === 'mixed',
        used_ai: routed.used_ai,
        used_voice: false,
      });

      setNlpPreview(routed);

      if (routed.input_type === 'one_time_task' && routed.tasks.length > 0) {
        setNlpMessage('This looks like a one-time task, not a rhythm.');
        return;
      }

      if (routed.input_type === 'nudge') {
        setNlpMessage('This may work better as a gentle nudge than a rhythm.');
        return;
      }

      if (routed.rhythms.length > 0) {
        applyParsedRhythmToForm(routed.rhythms[0]);
        setNlpMessage(
          routed.input_type === 'mixed'
            ? 'I found both tasks and rhythms. I loaded the first rhythm below.'
            : 'Preview loaded. Edit anything below before saving.',
        );
        return;
      }

      setNlpMessage('I need one clear recurring action to turn this into a rhythm.');
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] NLP preview failed:', error?.message ?? error);
      trackEvent('rhythm_nlp_failed', {
        reason_type: 'preview_failed',
        used_ai: false,
      });
      setNlpMessage('Could not preview that rhythm. You can still set it up manually.');
    } finally {
      setIsPreviewingNlp(false);
    }
  }

  async function addNlpTaskAsTask() {
    const task = nlpPreview?.tasks?.[0];
    if (!task?.title || !user?.id) return;
    setIsSaving(true);
    try {
      await createTaskFromDraft(
        {
          title: task.title,
          category: task.category ?? 'focus',
          importance: task.importance ?? 'a_lot',
          difficulty: task.difficulty ?? '3',
          estimated_minutes: task.estimated_minutes ?? null,
          preferred_time: task.preferred_time ?? 'anytime',
          due_date: task.due_date ?? null,
          due_time: task.due_time ?? null,
          source: 'rhythm_nlp_redirect',
          status: 'active',
          is_actionable: true,
        },
        { userId: user.id, source: 'rhythm_nlp_redirect' },
      );
      resetEditSheetState();
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] add NLP task failed:', error?.message ?? error);
      setNlpMessage('Could not add that task. Try again.');
    } finally {
      setIsSaving(false);
    }
  }

  function setDurationOption(value) {
    setForm((current) => {
      const nextValue = current.duration_option === value ? '' : value;
      return {
        ...current,
        duration_option: nextValue,
        estimated_minutes: nextValue && nextValue !== 'custom' ? nextValue : '',
      };
    });
  }

  function updateStep(index, value) {
    setForm((current) => ({
      ...current,
      micro_steps: current.micro_steps.map((step, stepIndex) =>
        stepIndex === index ? value : step,
      ),
    }));
  }

  function toggleFormArray(key, value) {
    setForm((current) => {
      const currentValues = asArray(current[key]);
      const nextValues = currentValues.includes(value)
        ? currentValues.filter((item) => item !== value)
        : [...currentValues, value];
      return { ...current, [key]: nextValues };
    });
  }

  function renderTargetCount(label) {
    return (
      <>
        <Text style={stylesThemed.fieldLabel}>{label}</Text>
        <View style={stylesThemed.chipRow}>
          {TARGET_COUNTS.map((count) => (
            <Pressable
              key={count}
              style={[
                stylesThemed.chip,
                Number(form.target_frequency_count) === count && stylesThemed.chipActive,
              ]}
              onPress={() => setFormValue('target_frequency_count', String(count))}>
              <Text
                style={[
                  stylesThemed.chipText,
                  Number(form.target_frequency_count) === count && stylesThemed.chipTextActive,
                ]}>
                {count === 1 ? 'Once' : `${count}x`}
              </Text>
            </Pressable>
          ))}
          <TextInput
            value={
              TARGET_COUNTS.includes(Number(form.target_frequency_count))
                ? ''
                : form.target_frequency_count
            }
            onChangeText={(value) =>
              setFormValue('target_frequency_count', value.replace(/[^0-9]/g, ''))
            }
            keyboardType="number-pad"
            style={[stylesThemed.input, { width: 90, marginBottom: 0 }]}
            placeholder="Custom"
            placeholderTextColor={UI.faint}
          />
        </View>
      </>
    );
  }

  async function onSave() {
    if (!user?.id) {
      setSaveError('Sign in again before saving this rhythm.');
      return;
    }

    if (!form.title.trim()) {
      setSaveError('Add a title before saving.');
      return;
    }

    setIsSaving(true);
    setSaveError(null);

    const payload = {
      title: form.title.trim(),
      frequency: form.frequency,
      scheduling_style: form.scheduling_style,
      target_frequency_count:
        form.scheduling_style === 'fixed' ? null : Number(form.target_frequency_count) || 1,
      fixed_days:
        form.scheduling_style === 'fixed' && form.frequency === 'weekly'
          ? form.fixed_days
          : null,
      fixed_dates:
        form.scheduling_style === 'fixed' && form.frequency === 'monthly'
          ? form.fixed_dates
          : null,
      preferred_days:
        form.scheduling_style === 'flexible_with_preferred_days' && form.frequency === 'weekly'
          ? form.preferred_days
          : null,
      preferred_dates:
        form.scheduling_style === 'flexible_with_preferred_days' && form.frequency === 'monthly'
          ? form.preferred_dates
          : null,
      scheduled_day:
        form.frequency === 'weekly'
          ? (form.fixed_days[0] ?? form.preferred_days[0] ?? form.scheduled_day)
          : null,
      scheduled_month: form.frequency === 'yearly' ? form.scheduled_month : null,
      scheduled_month_day:
        form.frequency === 'monthly'
          ? (form.fixed_dates[0] ?? form.preferred_dates[0] ?? form.scheduled_month_day)
          : form.frequency === 'yearly'
            ? form.scheduled_month_day
            : null,
      custom_every:
        form.frequency === 'custom'
          ? Number(form.custom_every) || 1
          : null,
      custom_unit: form.frequency === 'custom' ? form.custom_unit : null,
      preferred_time: form.preferred_time,
      scheduled_time: form.scheduled_time?.trim() || null,
      auto_surface: form.auto_surface,
      needs_breakdown: form.needs_breakdown,
      micro_steps: form.needs_breakdown
        ? form.micro_steps.map((step) => step.trim()).filter(Boolean).slice(0, 7)
        : null,
      streak_icon: form.streak_icon,
      estimated_minutes: Number(form.estimated_minutes) || null,
      timed: Boolean(Number(form.estimated_minutes)),
    };

    try {
      if (editingRhythm) {
        await updateRhythm(editingRhythm.id, user.id, payload);
      } else {
        await createRhythmFromDraft(payload, {
          userId: user.id,
          source: nlpPreview?.rhythms?.length ? 'natural_language' : 'manual',
        });
        trackRhythmCreated(user.id, payload);
        if (nlpPreview?.rhythms?.length) {
          trackEvent('rhythm_nlp_saved', {
            detected_count: nlpPreview.rhythms.length,
            used_ai: nlpPreview.used_ai === true,
            used_voice: false,
          });
        }
      }
      resetEditSheetState();
      await loadRhythms();
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] save failed:', error?.message ?? error);
      const message = String(error?.message ?? '');
      setSaveError(message || 'Could not save this rhythm. Try again.');
    } finally {
      setIsSaving(false);
    }
  }

  async function onCompleteRhythm(rhythm) {
    if (!user?.id) return;
    if (completingRhythmIds.has(rhythm.id)) return;
    if (isCompletedToday(rhythm)) return;

    const dueKey = getRhythmDueKey(rhythm);
    const timingState = getRhythmTimingState(rhythm);
    setCompletingRhythmIds((current) => new Set(current).add(rhythm.id));
    try {
      const updatedRhythm = await completeRhythm(rhythm.id, user.id, dueKey);
      if (updatedRhythm?.already_completed) {
        setRhythms((current) =>
          current.map((item) =>
            item.id === rhythm.id ||
            item.local_id === rhythm.local_id ||
            (item.remote_id && item.remote_id === rhythm.remote_id)
              ? { ...item, ...updatedRhythm }
              : item,
          ),
        );
        return;
      }
      const progress = await updateRhythmProgressAfterCompletion(updatedRhythm ?? rhythm, {
        userId: user.id,
        dueKey,
      });
      if (progress) {
        const progressKey = progress.remote_rhythm_id ?? progress.rhythm_id;
        setRhythmProgress((current) => [
          progress,
          ...current.filter((item) => (item.remote_rhythm_id ?? item.rhythm_id) !== progressKey),
        ]);
      }
      trackRhythmCompleted(user.id, updatedRhythm ?? rhythm, {
        timing_state: timingState.state,
        was_due: timingState.state === 'due',
        was_overdue: timingState.state === 'overdue',
      });
      void trackBehavioralEvent('rhythm_completed', {
        userId: user.id,
        rhythm_id: rhythm.remote_id ?? rhythm.id,
        task_category: rhythm.category ?? 'rhythm',
        source: 'rhythms',
        metadata: {
          timing_state: timingState.state,
          was_due: timingState.state === 'due',
          was_overdue: timingState.state === 'overdue',
        },
      });
      void trackWorkActivity('rhythm_completed', { userId: user.id });
      void import('@/utils/smartReminders')
        .then(({ cancelSmartReminderForItem }) =>
          cancelSmartReminderForItem(updatedRhythm?.remote_id ?? updatedRhythm?.id ?? rhythm.remote_id ?? rhythm.id),
        )
        .catch(() => null);
      if (updatedRhythm) {
        setRhythms((current) =>
          current.map((item) =>
            item.id === rhythm.id ||
            item.local_id === rhythm.local_id ||
            (item.remote_id && item.remote_id === rhythm.remote_id)
              ? { ...item, ...updatedRhythm }
              : item,
          ),
        );
      }
      setTimeout(() => {
        void loadRhythms({ background: true });
      }, 800);
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] complete failed:', error?.message ?? error);
    } finally {
      setCompletingRhythmIds((current) => {
        const next = new Set(current);
        next.delete(rhythm.id);
        return next;
      });
    }
  }

  async function onConfirmDeleteRhythm() {
    if (isDeleting) return;

    if (!editingRhythm?.id) {
      setSaveError('Could not delete this rhythm. Try again.');
      setConfirmDeleteOpen(false);
      return;
    }

    if (!user?.id) {
      setSaveError('Sign in again before deleting this rhythm.');
      setConfirmDeleteOpen(false);
      return;
    }

    setIsDeleting(true);
    try {
      await archiveRhythm(editingRhythm.id, user.id);
      resetEditSheetState();
      await loadRhythms();
    } catch (error) {
      if (__DEV__) console.warn('[rhythms] delete failed:', error?.message ?? error);
      setSaveError('Could not delete this rhythm. Try again.');
      setConfirmDeleteOpen(false);
    } finally {
      setIsDeleting(false);
    }
  }

  function renderRhythm(rhythm, index = 0) {
    const doneToday = isCompletedToday(rhythm);
    const isCompleting = completingRhythmIds.has(rhythm.id);
    const due = isDue(rhythm);
    const urgency = getUrgencyLevel(rhythm);
    const progress = progressForRhythm(rhythmProgress, rhythm);
    const rateLabel = consistencyLabel(progress);

    return (
      <Pressable
        key={rhythmRenderKey(rhythm, index)}
        style={[
          stylesThemed.rhythmCard,
          due && !doneToday && stylesThemed.rhythmCardDue,
          doneToday && stylesThemed.rhythmCardDone,
        ]}
        onPress={() => openEditModal(rhythm)}>
        <View style={stylesThemed.rhythmIcon}>
          <Feather name={ICONS[rhythm.streak_icon] ?? 'activity'} size={16} color={UI.muted} />
        </View>
        <View style={stylesThemed.rhythmBody}>
          <Text numberOfLines={1} style={stylesThemed.rhythmTitle}>
            {rhythm.title}
          </Text>
          <Text style={stylesThemed.rhythmMeta}>
            {progress?.tier_badge && progress.tier_badge !== 'No Signal'
              ? `${progress.tier_badge} - ${rateLabel}`
              : 'No Signal'}
          </Text>
          <Text style={stylesThemed.rhythmMeta}>
            {formatDue(rhythm)}
            {rhythm.estimated_minutes ? `  ${rhythm.estimated_minutes} min` : ''}
          </Text>
          {due && !doneToday ? (
            <Text style={[stylesThemed.rhythmMeta, { color: urgency === 'low' ? UI.faint : UI.blue2 }]}>
              Ready when you are
            </Text>
          ) : null}
        </View>
        <View style={stylesThemed.progressBox}>
          <Text style={stylesThemed.progressBadge}>{progress?.tier_badge ?? 'No Signal'}</Text>
          <Text style={stylesThemed.progressRate}>
            {progress?.tier_badge && progress.tier_badge !== 'No Signal' ? rateLabel : 'No signal yet'}
          </Text>
        </View>
        <Pressable
          hitSlop={10}
          style={[
            stylesThemed.completeCircle,
            doneToday && stylesThemed.completeCircleDone,
            isCompleting && { opacity: 0.5 },
          ]}
          onPress={() => onCompleteRhythm(rhythm)}
          disabled={doneToday || isCompleting}>
          {doneToday ? <Feather name="check" size={13} color="#FFFFFF" /> : null}
        </Pressable>
      </Pressable>
    );
  }

  function renderScheduleFields() {
    if (form.frequency === 'weekly') {
      if (form.scheduling_style === 'flexible') {
        return renderTargetCount('Weekly target');
      }

      if (form.scheduling_style === 'flexible_with_preferred_days') {
        return (
          <>
            {renderTargetCount('Weekly target')}
            <Text style={stylesThemed.fieldLabel}>Preferred weekdays</Text>
            <View style={stylesThemed.chipRow}>
              {WEEKDAYS.map((day, index) => (
                <Pressable
                  key={day}
                  style={[
                    stylesThemed.chip,
                    form.preferred_days.includes(index) && stylesThemed.chipActive,
                  ]}
                  onPress={() => toggleFormArray('preferred_days', index)}>
                  <Text
                    style={[
                      stylesThemed.chipText,
                      form.preferred_days.includes(index) && stylesThemed.chipTextActive,
                    ]}>
                    {day}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        );
      }

      return (
        <>
          <Text style={stylesThemed.fieldLabel}>Fixed weekdays</Text>
          <View style={stylesThemed.chipRow}>
            {WEEKDAYS.map((day, index) => (
              <Pressable
                key={day}
                style={[
                  stylesThemed.chip,
                  form.fixed_days.includes(index) && stylesThemed.chipActive,
                ]}
                onPress={() => toggleFormArray('fixed_days', index)}>
                <Text
                  style={[
                    stylesThemed.chipText,
                    form.fixed_days.includes(index) && stylesThemed.chipTextActive,
                  ]}>
                  {day}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      );
    }

    if (form.frequency === 'monthly') {
      if (form.scheduling_style === 'flexible') {
        return renderTargetCount('Monthly target');
      }

      if (form.scheduling_style === 'flexible_with_preferred_days') {
        return (
          <>
            {renderTargetCount('Monthly target')}
            <Text style={stylesThemed.fieldLabel}>Preferred dates</Text>
            <View style={stylesThemed.chipRow}>
              {Array.from({ length: 31 }).map((_, index) => {
                const day = index + 1;
                return (
                  <Pressable
                    key={day}
                    style={[
                      stylesThemed.chip,
                      form.preferred_dates.includes(day) && stylesThemed.chipActive,
                    ]}
                    onPress={() => toggleFormArray('preferred_dates', day)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.preferred_dates.includes(day) && stylesThemed.chipTextActive,
                      ]}>
                      {day}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        );
      }

      return (
        <>
          <Text style={stylesThemed.fieldLabel}>Fixed dates</Text>
          <View style={stylesThemed.chipRow}>
            {Array.from({ length: 31 }).map((_, index) => {
              const day = index + 1;
              return (
                <Pressable
                  key={day}
                  style={[
                    stylesThemed.chip,
                    form.fixed_dates.includes(day) && stylesThemed.chipActive,
                  ]}
                  onPress={() => toggleFormArray('fixed_dates', day)}>
                  <Text
                    style={[
                      stylesThemed.chipText,
                      form.fixed_dates.includes(day) && stylesThemed.chipTextActive,
                    ]}>
                    {day}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      );
    }

    if (form.frequency === 'yearly') {
      return (
        <>
          <Text style={stylesThemed.fieldLabel}>Month</Text>
          <View style={stylesThemed.chipRow}>
            {MONTHS.map((month, index) => (
              <Pressable
                key={month}
                style={[stylesThemed.chip, form.scheduled_month === index + 1 && stylesThemed.chipActive]}
                onPress={() => setFormValue('scheduled_month', index + 1)}>
                <Text
                  style={[
                    stylesThemed.chipText,
                    form.scheduled_month === index + 1 && stylesThemed.chipTextActive,
                  ]}>
                  {month}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={stylesThemed.fieldLabel}>Day</Text>
          <View style={stylesThemed.chipRow}>
            {Array.from({ length: 31 }).map((_, index) => {
              const day = index + 1;
              return (
                <Pressable
                  key={day}
                  style={[stylesThemed.chip, form.scheduled_month_day === day && stylesThemed.chipActive]}
                  onPress={() => setFormValue('scheduled_month_day', day)}>
                  <Text
                    style={[
                      stylesThemed.chipText,
                      form.scheduled_month_day === day && stylesThemed.chipTextActive,
                    ]}>
                    {day}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      );
    }

    if (form.frequency === 'custom') {
      return (
        <>
          <Text style={stylesThemed.fieldLabel}>Custom rhythm</Text>
          <TextInput
            value={form.custom_every}
            onChangeText={(value) => setFormValue('custom_every', value.replace(/[^0-9]/g, ''))}
            keyboardType="number-pad"
            style={stylesThemed.input}
            placeholder="Every"
            placeholderTextColor={UI.faint}
          />
          <View style={stylesThemed.chipRow}>
            {['days', 'weeks', 'months'].map((unit) => (
              <Pressable
                key={unit}
                style={[stylesThemed.chip, form.custom_unit === unit && stylesThemed.chipActive]}
                onPress={() => setFormValue('custom_unit', unit)}>
                <Text
                  style={[
                    stylesThemed.chipText,
                    form.custom_unit === unit && stylesThemed.chipTextActive,
                  ]}>
                  {unit}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      );
    }

    return null;
  }

  return (
    <View style={stylesThemed.root}>
      <View style={stylesThemed.header}>
        <Text style={stylesThemed.title}>Rhythms</Text>
        <Pressable style={stylesThemed.iconButton} onPress={openCreateModal}>
          <Feather name="plus" size={18} color={UI.text} />
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={stylesThemed.filterRow}>
        {FILTERS.map((item) => (
          <Pressable
            key={item}
            style={[stylesThemed.filterPill, filter === item && stylesThemed.filterPillActive]}
            onPress={() => setFilter(item)}>
            <Text style={[stylesThemed.filterText, filter === item && stylesThemed.filterTextActive]}>
              {item === 'all' ? 'All' : item}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={stylesThemed.content} showsVerticalScrollIndicator={false}>
        <CoachMarkTour
          tourKey="rhythms"
          steps={[
            {
              targetLabel: 'Rhythm input',
              title: 'Build rhythms.',
              body: 'Add repeatable actions like study every night or gym 3 times a week.',
              placement: 'center',
            },
            {
              targetLabel: 'Rhythm progress',
              title: 'Track consistency.',
              body: 'DROME tracks rhythm progress with calm signals and steady context.',
              placement: 'center',
            },
          ]}
        />

        {showInitialLoading ? (
          <ActivityIndicator color={UI.blue} />
        ) : grouped.length > 0 ? (
          grouped.map((group) => (
            <View key={group.frequency}>
              <SectionTitle stylesThemed={stylesThemed}>{group.frequency}</SectionTitle>
              {group.data.map(renderRhythm)}
            </View>
          ))
        ) : (
          <View style={stylesThemed.empty}>
            <Text style={stylesThemed.emptyTitle}>No rhythms yet</Text>
            <Text style={stylesThemed.emptyText}>
              Add a gentle repeatable rhythm for the things you want DROME to remember.
            </Text>
          </View>
        )}
      </ScrollView>

      <Pressable style={stylesThemed.fab} onPress={openCreateModal}>
        <Feather name="plus" size={16} color="#08111F" />
        <Text style={stylesThemed.fabText}>Add rhythm</Text>
      </Pressable>

      <Modal
        visible={modalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (confirmDeleteOpen) {
            setConfirmDeleteOpen(false);
            return;
          }

          resetEditSheetState();
        }}>
        <View style={stylesThemed.modalOverlay}>
          <View style={stylesThemed.sheet}>
            <View style={stylesThemed.grabber} />
            <View style={stylesThemed.sheetHeader}>
              <Text style={stylesThemed.sheetTitle}>
                {editingRhythm ? 'Edit Rhythm' : 'Add Rhythm'}
              </Text>
              <Pressable hitSlop={12} onPress={resetEditSheetState}>
                <Feather name="x" size={20} color={UI.text} />
              </Pressable>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              {!editingRhythm ? (
                <>
                  <Text style={stylesThemed.fieldLabel}>What should DROME help you repeat?</Text>
                  <TextInput
                    value={nlpText}
                    onChangeText={setNlpText}
                    style={stylesThemed.input}
                    placeholder="Try: workout every morning"
                    placeholderTextColor={UI.faint}
                  />
                  <View style={stylesThemed.chipRow}>
                    <Pressable
                      style={[stylesThemed.chip, nlpText.trim() && stylesThemed.chipActive]}
                      onPress={previewNaturalRhythm}
                      disabled={!nlpText.trim() || isPreviewingNlp}>
                      {isPreviewingNlp ? (
                        <ActivityIndicator color={UI.blue2} />
                      ) : (
                        <Text
                          style={[
                            stylesThemed.chipText,
                            nlpText.trim() && stylesThemed.chipTextActive,
                          ]}>
                          Preview rhythm
                        </Text>
                      )}
                    </Pressable>
                    <Pressable
                      style={stylesThemed.chip}
                      onPress={() => {
                        setNlpMessage('Manual setup is ready below.');
                        setNlpPreview(null);
                      }}>
                      <Text style={stylesThemed.chipText}>Set up manually</Text>
                    </Pressable>
                  </View>
                  {nlpMessage ? <Text style={stylesThemed.saveError}>{nlpMessage}</Text> : null}
                  {nlpPreview?.input_type === 'one_time_task' && nlpPreview.tasks?.length > 0 ? (
                    <View style={stylesThemed.chipRow}>
                      <Pressable style={[stylesThemed.chip, stylesThemed.chipActive]} onPress={addNlpTaskAsTask}>
                        <Text style={[stylesThemed.chipText, stylesThemed.chipTextActive]}>
                          Add as task
                        </Text>
                      </Pressable>
                      <Pressable
                        style={stylesThemed.chip}
                        onPress={() => {
                          setNlpPreview(null);
                          setNlpMessage(null);
                        }}>
                        <Text style={stylesThemed.chipText}>Edit text</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {nlpPreview?.input_type === 'mixed' ? (
                    <View style={stylesThemed.chipRow}>
                      <Pressable
                        style={[stylesThemed.chip, stylesThemed.chipActive]}
                        onPress={() => setNlpMessage('I loaded the rhythm below. Save it when it looks right.')}>
                        <Text style={[stylesThemed.chipText, stylesThemed.chipTextActive]}>
                          Keep only rhythms
                        </Text>
                      </Pressable>
                      <Pressable
                        style={stylesThemed.chip}
                        onPress={() => setNlpMessage('Use Brain Dump when you want to review tasks and rhythms together.')}>
                        <Text style={stylesThemed.chipText}>Review both</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {nlpPreview?.rhythms?.length > 1 ? (
                    <>
                      <Text style={stylesThemed.fieldLabel}>
                        {nlpPreview.rhythms.length} rhythms found
                      </Text>
                      <View style={stylesThemed.chipRow}>
                        {nlpPreview.rhythms.map((rhythm, index) => (
                          <Pressable
                            key={rhythm.id ?? `${rhythm.title}-${index}`}
                            style={[
                              stylesThemed.chip,
                              form.title === rhythm.title && stylesThemed.chipActive,
                            ]}
                            onPress={() => applyParsedRhythmToForm(rhythm)}>
                            <Text
                              style={[
                                stylesThemed.chipText,
                                form.title === rhythm.title && stylesThemed.chipTextActive,
                              ]}>
                              {rhythm.title}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </>
                  ) : null}
                </>
              ) : null}

              <Text style={stylesThemed.fieldLabel}>Title</Text>
              <TextInput
                value={form.title}
                onChangeText={(value) => setFormValue('title', value)}
                style={stylesThemed.input}
                placeholder="Morning planning"
                placeholderTextColor={UI.faint}
              />

              {editingRhythm ? (
                <View style={stylesThemed.progressPanel}>
                  <Text style={stylesThemed.progressPanelTitle}>Consistency Rate</Text>
                  <Text style={stylesThemed.progressPanelText}>
                    {editingProgress?.consistency_rate_30d === null || editingProgress?.consistency_rate_30d === undefined
                      ? 'No signal yet.'
                      : `${Math.round(editingProgress.consistency_rate_30d)}% over the last 30 days`}
                  </Text>
                  <Text style={stylesThemed.progressPanelTitle}>Tier Badge</Text>
                  <Text style={stylesThemed.progressPanelText}>{editingProgress?.tier_badge ?? 'No Signal'}</Text>
                  <Text style={stylesThemed.progressPanelTitle}>Next Signal</Text>
                  <Text style={stylesThemed.progressPanelText}>
                    {editingProgress?.next_signal ?? 'Complete it once to create the first signal.'}
                  </Text>
                  <Text style={stylesThemed.progressPanelTitle}>Personal Best</Text>
                  <Text style={stylesThemed.progressPanelText}>{personalBestLabel(editingProgress)}</Text>
                </View>
              ) : null}

              <Text style={stylesThemed.fieldLabel}>Scheduling style</Text>
              <View style={stylesThemed.chipRow}>
                {SCHEDULING_STYLES.map((style) => (
                  <Pressable
                    key={style.value}
                    style={[
                      stylesThemed.chip,
                      form.scheduling_style === style.value && stylesThemed.chipActive,
                    ]}
                    onPress={() => setFormValue('scheduling_style', style.value)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.scheduling_style === style.value && stylesThemed.chipTextActive,
                      ]}>
                      {style.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={stylesThemed.fieldLabel}>Frequency</Text>
              <View style={stylesThemed.chipRow}>
                {FREQUENCIES.map((frequency) => (
                  <Pressable
                    key={frequency}
                    style={[stylesThemed.chip, form.frequency === frequency && stylesThemed.chipActive]}
                    onPress={() => setFormValue('frequency', frequency)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.frequency === frequency && stylesThemed.chipTextActive,
                      ]}>
                      {frequency}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {renderScheduleFields()}

              <Text style={stylesThemed.fieldLabel}>Preferred time</Text>
              <View style={stylesThemed.chipRow}>
                {TIME_OPTIONS.map((time) => (
                  <Pressable
                    key={time}
                    style={[stylesThemed.chip, form.preferred_time === time && stylesThemed.chipActive]}
                    onPress={() => setFormValue('preferred_time', time)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.preferred_time === time && stylesThemed.chipTextActive,
                      ]}>
                      {time}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                value={form.scheduled_time}
                onChangeText={(value) =>
                  setFormValue('scheduled_time', value.replace(/[^0-9:]/g, '').slice(0, 5))
                }
                keyboardType="numbers-and-punctuation"
                style={stylesThemed.input}
                placeholder="Exact time optional, e.g. 08:30"
                placeholderTextColor={UI.faint}
              />

              <View style={stylesThemed.toggleRow}>
                <Text style={stylesThemed.toggleText}>DROME surfaces this automatically</Text>
                <Switch
                  value={form.auto_surface}
                  onValueChange={(value) => setFormValue('auto_surface', value)}
                  trackColor={{ true: 'rgba(78, 139, 255, 0.44)', false: 'rgba(255, 255, 255, 0.14)' }}
                  thumbColor={form.auto_surface ? UI.blue2 : '#8A909A'}
                />
              </View>

              <View style={stylesThemed.toggleRow}>
                <Text style={stylesThemed.toggleText}>Add steps to this rhythm</Text>
                <Switch
                  value={form.needs_breakdown}
                  onValueChange={(value) => setFormValue('needs_breakdown', value)}
                  trackColor={{ true: 'rgba(78, 139, 255, 0.44)', false: 'rgba(255, 255, 255, 0.14)' }}
                  thumbColor={form.needs_breakdown ? UI.blue2 : '#8A909A'}
                />
              </View>

              {form.needs_breakdown ? (
                <>
                  <Text style={stylesThemed.fieldLabel}>Steps</Text>
                  {form.micro_steps.map((step, index) => (
                    <View key={index} style={stylesThemed.stepRow}>
                      <TextInput
                        value={step}
                        onChangeText={(value) => updateStep(index, value)}
                        style={[stylesThemed.input, stylesThemed.stepInput]}
                        placeholder={`Step ${index + 1}`}
                        placeholderTextColor={UI.faint}
                      />
                      <Pressable
                        hitSlop={10}
                        onPress={() =>
                          setFormValue(
                            'micro_steps',
                            form.micro_steps.filter((_, stepIndex) => stepIndex !== index),
                          )
                        }>
                        <Feather name="minus-circle" size={18} color={UI.faint} />
                      </Pressable>
                    </View>
                  ))}
                  {form.micro_steps.length < 7 ? (
                    <Pressable
                      style={[stylesThemed.chip, { alignSelf: 'flex-start', marginBottom: 14 }]}
                      onPress={() => setFormValue('micro_steps', [...form.micro_steps, ''])}>
                      <Text style={stylesThemed.chipText}>Add step</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : null}

              <Text style={stylesThemed.fieldLabel}>Rhythm icon</Text>
              <View style={stylesThemed.chipRow}>
                {Object.keys(ICONS).map((icon) => (
                  <Pressable
                    key={icon}
                    style={[stylesThemed.chip, form.streak_icon === icon && stylesThemed.chipActive]}
                    onPress={() => setFormValue('streak_icon', icon)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.streak_icon === icon && stylesThemed.chipTextActive,
                      ]}>
                      {icon}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={stylesThemed.fieldLabel}>Estimated duration</Text>
              <View style={stylesThemed.chipRow}>
                {DURATION_OPTIONS.map((option) => (
                  <Pressable
                    key={option.value}
                    style={[
                      stylesThemed.chip,
                      form.duration_option === option.value && stylesThemed.chipActive,
                    ]}
                    onPress={() => setDurationOption(option.value)}>
                    <Text
                      style={[
                        stylesThemed.chipText,
                        form.duration_option === option.value && stylesThemed.chipTextActive,
                      ]}>
                      {option.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextInput
                value={form.estimated_minutes}
                onChangeText={(value) => {
                  setForm((current) => ({
                    ...current,
                    estimated_minutes: value.replace(/[^0-9]/g, ''),
                    duration_option: 'custom',
                  }));
                }}
                keyboardType="number-pad"
                style={stylesThemed.input}
                placeholder="Optional minutes"
                placeholderTextColor={UI.faint}
              />

              {saveError ? <Text style={stylesThemed.saveError}>{saveError}</Text> : null}

              <Pressable style={stylesThemed.saveButton} onPress={onSave} disabled={isSaving}>
                {isSaving ? (
                  <ActivityIndicator color="#08111F" />
                ) : (
                  <Text style={stylesThemed.saveText}>Save rhythm</Text>
                )}
              </Pressable>

              {editingRhythm ? (
                <View style={stylesThemed.dangerZone}>
                  <Text style={stylesThemed.dangerLabel}>Danger zone</Text>
                  <Pressable
                    style={stylesThemed.deleteButton}
                    onPress={() => {
                      if (!editingRhythm?.id) {
                        setSaveError('Could not delete this rhythm. Try again.');
                        return;
                      }
                      setConfirmDeleteOpen(true);
                    }}>
                    <Text style={stylesThemed.deleteButtonText}>Delete rhythm</Text>
                  </Pressable>
                </View>
              ) : null}
            </ScrollView>
          </View>

          {confirmDeleteOpen ? (
            <View style={stylesThemed.confirmOverlay}>
              <View style={stylesThemed.confirmCard}>
                <Text style={stylesThemed.confirmTitle}>Delete this rhythm?</Text>
                <Text style={stylesThemed.confirmMessage}>
                  If you delete this rhythm, its progress history will be removed.
                </Text>
                <View style={stylesThemed.confirmActions}>
                  <Pressable
                    style={stylesThemed.confirmCancel}
                    onPress={() => {
                      setConfirmDeleteOpen(false);
                    }}
                    disabled={isDeleting}>
                    <Text style={stylesThemed.confirmCancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    style={stylesThemed.confirmDelete}
                    onPress={onConfirmDeleteRhythm}
                    disabled={isDeleting}>
                    {isDeleting ? (
                      <ActivityIndicator color="#08111F" />
                    ) : (
                      <Text style={stylesThemed.confirmDeleteText}>Delete rhythm</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}
