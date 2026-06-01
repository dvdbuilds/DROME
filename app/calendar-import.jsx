import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import {
  getCalendarImportPermissionStatus,
  getStagedCalendarImports,
  importUpcomingCalendarItems,
  removeStagedCalendarImport,
  requestCalendarImportPermission,
  resetCalendarImportTestState,
  updateStagedCalendarImport,
} from '@/utils/calendarImport';
import { buildCalendarConversionSuggestion } from '@/utils/calendarConversionRules';
import { createRhythmFromDraft } from '@/utils/rhythmStore';
import { createTaskFromDraft } from '@/utils/taskStore';
import { trackEvent } from '@/utils/analytics';

const TYPE_LABELS = {
  task: 'DROME thinks this is a task',
  rhythm: 'DROME thinks this is a rhythm',
  reminder: 'Prep reminder',
  prep_reminder: 'Prep reminder',
  social_reminder: 'Social reminder',
  execution_window: 'Work window',
  work_window: 'Work window',
  ignore: 'No DROME item needed',
};
const TYPE_OPTIONS = ['task', 'rhythm', 'reminder', 'social_reminder', 'execution_window'];
const IMPORT_WINDOW_OPTIONS = [14, 30, 60, 90];
const ADDABLE_TYPES = new Set([
  'task',
  'rhythm',
  'reminder',
  'prep_reminder',
  'social',
  'social_reminder',
  'work_window',
  'execution_window',
]);
const ITEM_TYPE_LABELS = {
  event: 'Event',
  reminder: 'Reminder',
  birthday: 'Birthday',
  task_later: 'Task later',
  unknown: 'Unknown',
};

function formatDateTime(value, allDay = false) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return 'No time found';
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: allDay ? undefined : 'numeric',
    minute: allDay ? undefined : '2-digit',
  }).format(date);
}

function statusCopy(status) {
  if (status === 'converted') return 'Saved to DROME';
  return 'Pending review';
}

function reasonCopy(reason) {
  const normalized = String(reason ?? '').trim();
  if (!normalized) return null;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function isActiveReviewItem(item) {
  return item?.status !== 'converted';
}

function normalizeDromeType(type) {
  const normalized = String(type ?? '').trim().toLowerCase();
  if (normalized === 'prep_reminder') return 'reminder';
  if (normalized === 'work_window') return 'execution_window';
  if (normalized === 'social') return 'social_reminder';
  return normalized;
}

function isAddableSuggestion(item) {
  return (
    isActiveReviewItem(item) &&
    item?.should_create_drome_item !== false &&
    ADDABLE_TYPES.has(normalizeDromeType(item?.suggested_type))
  );
}

function isSelectableReviewItem(item) {
  return isAddableSuggestion(item);
}

function calendarItemKey(item = {}) {
  if (item.id) return String(item.id);
  return [
    item.provider ?? 'device',
    item.itemType ?? item.item_type ?? 'unknown',
    item.calendar_id ?? item.calendarId ?? 'unknown_calendar',
    item.item_id ?? item.event_id ?? item.reminder_id ?? 'unknown_item',
    item.start_at ?? item.startDate ?? 'unknown_start',
  ]
    .filter(Boolean)
    .join(':');
}

function addButtonLabel(item) {
  const suggestedTitle = suggestedActionTitle(item);
  if (suggestedTitle) return `Add ${suggestedTitle.slice(0, 44)}`;
  const type = normalizeDromeType(item.suggested_type);
  if (type === 'task') return 'Add as task';
  if (type === 'rhythm') return 'Add as rhythm';
  if (type === 'reminder') return 'Add reminder';
  if (type === 'social_reminder') return 'Add social reminder';
  if (type === 'execution_window') return 'Save work window';
  return 'Add to DROME';
}

function actionCopy(item) {
  const type = normalizeDromeType(item.suggested_type);
  if (item.status === 'converted') return 'Already saved to DROME.';
  if (type === 'task') return 'DROME will save this as a task.';
  if (type === 'rhythm') return 'DROME will save this as a rhythm.';
  if (type === 'reminder') return 'DROME will save this as a prep action.';
  if (type === 'social_reminder') return 'DROME will save this as a small social action.';
  if (type === 'execution_window') return 'DROME will save this as a planned action for that window.';
  if (type === 'ignore') return 'DROME does not think this needs to become an action.';
  return 'DROME will save this as an action.';
}

function suggestedActionTitle(item) {
  const suggestion = currentSuggestionForItem(item);
  const type = normalizeDromeType(suggestion.type);
  if (type === 'task') return suggestion.payload?.task?.title ?? null;
  if (type === 'rhythm') return suggestion.payload?.rhythm?.title ?? null;
  if (type === 'reminder') return suggestion.payload?.reminder?.title ?? null;
  if (type === 'social_reminder') return suggestion.payload?.social_reminder?.title ?? null;
  if (type === 'execution_window') return suggestion.payload?.execution_window?.title ?? null;
  return null;
}

function itemTypeLabel(itemType) {
  return ITEM_TYPE_LABELS[itemType] ?? ITEM_TYPE_LABELS.unknown;
}

function typeOptionLabel(type) {
  if (type === 'execution_window') return 'Work window';
  if (type === 'social_reminder') return 'Social';
  if (type === 'reminder') return 'Prep';
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function suggestionLabel(item = {}) {
  if (item.calendar_role === 'existing_support') return 'DROME thinks this is prep';
  if (item.calendar_role === 'generated_support') return 'Generated prep';
  return TYPE_LABELS[normalizeDromeType(item.suggested_type)] ?? TYPE_LABELS.task;
}

function payloadKeyForType(type) {
  if (type === 'task') return 'task';
  if (type === 'rhythm') return 'rhythm';
  if (type === 'reminder') return 'reminder';
  if (type === 'social_reminder') return 'social_reminder';
  if (type === 'execution_window') return 'execution_window';
  return null;
}

function currentSuggestionForItem(item) {
  const type = normalizeDromeType(item?.suggested_type);
  if (type === 'ignore') {
    return {
      type,
      confidence: item.suggestion_confidence ?? 'medium',
      reason: item.suggestion_reason ?? 'saved suggestion',
      payload: item.suggested_payload ?? {},
    };
  }
  const payloadKey = payloadKeyForType(type);
  if (payloadKey && item?.suggested_payload?.[payloadKey]) {
    return {
      type,
      confidence: item.suggestion_confidence ?? 'medium',
      reason: item.suggestion_reason ?? 'saved suggestion',
      payload: item.suggested_payload,
    };
  }
  return buildCalendarConversionSuggestion(item, type);
}

function isoDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

function isoTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function buildTaskDraftFromSuggestion(item, suggestion) {
  const type = normalizeDromeType(suggestion.type);
  if (type === 'task') return suggestion.payload.task;

  if (type === 'reminder' && suggestion.payload.reminder) {
    const reminder = suggestion.payload.reminder;
    return {
      title: reminder.title,
      category: 'focus',
      importance: 'kinda',
      difficulty: '2',
      estimated_minutes: 10,
      preferred_time: 'anytime',
      due_date: isoDate(reminder.reminder_at ?? item.start_at),
      due_time: isoTime(reminder.reminder_at ?? item.start_at),
      source: 'calendar_import',
      status: 'active',
      is_actionable: true,
      original_text: item.title?.slice(0, 160) ?? null,
    };
  }

  if (type === 'social_reminder' && suggestion.payload.social_reminder) {
    const social = suggestion.payload.social_reminder;
    return {
      title: social.title,
      category: 'errands',
      importance: 'kinda',
      difficulty: '1',
      estimated_minutes: 5,
      preferred_time: 'anytime',
      due_date: isoDate(social.reminder_at ?? item.start_at),
      due_time: null,
      source: 'calendar_import',
      status: 'active',
      is_actionable: true,
      original_text: item.title?.slice(0, 160) ?? null,
    };
  }

  if (type === 'execution_window' && suggestion.payload.execution_window) {
    const window = suggestion.payload.execution_window;
    return {
      title: window.title,
      category: 'focus',
      importance: 'a_lot',
      difficulty: '3',
      estimated_minutes: window.estimated_minutes ?? null,
      preferred_time: 'anytime',
      due_date: isoDate(window.start_at),
      due_time: isoTime(window.start_at),
      source: 'calendar_import',
      status: 'active',
      is_actionable: true,
      original_text: item.title?.slice(0, 160) ?? null,
    };
  }

  return null;
}

function prepareTaskDraftForSave(draft) {
  const title = String(draft?.title ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  return {
    ...draft,
    title,
    status: draft.status ?? 'active',
    source: draft.source ?? 'calendar_import',
    is_actionable: draft.is_actionable !== false,
  };
}

function getCreatedEntityId(created) {
  return (
    created?.id ??
    created?.remote_id ??
    created?.local_id ??
    created?.task?.id ??
    created?.task?.remote_id ??
    created?.task?.local_id ??
    created?.item?.id ??
    created?.item?.remote_id ??
    created?.item?.local_id ??
    created?.data?.id ??
    created?.data?.remote_id ??
    created?.data?.local_id ??
    created?.localItem?.id ??
    created?.localItem?.remote_id ??
    created?.localItem?.local_id ??
    null
  );
}

export default function CalendarImportScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [items, setItems] = useState([]);
  const [permissionStatus, setPermissionStatus] = useState('unknown');
  const [message, setMessage] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [convertingIds, setConvertingIds] = useState(() => new Set());
  const convertingIdsRef = useRef(new Set());
  const [isBulkAdding, setIsBulkAdding] = useState(false);
  const [importWindowDays, setImportWindowDays] = useState(60);
  const [editingId, setEditingId] = useState(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [editingType, setEditingType] = useState(null);

  const activeItems = useMemo(() => items.filter(isActiveReviewItem), [items]);
  const selectableItems = useMemo(() => activeItems.filter(isSelectableReviewItem), [activeItems]);
  const selectedItems = useMemo(
    () => activeItems.filter((item) => selectedIds.has(calendarItemKey(item)) && isSelectableReviewItem(item)),
    [activeItems, selectedIds],
  );
  const allSelectableSelected =
    selectableItems.length > 0 && selectableItems.every((item) => selectedIds.has(calendarItemKey(item)));
  const someSelectableSelected = selectedItems.length > 0 && !allSelectableSelected;

  const loadStagedItems = useCallback(async () => {
    if (!userId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    const [permission, staged] = await Promise.all([
      getCalendarImportPermissionStatus(),
      getStagedCalendarImports(userId),
    ]);
    if (__DEV__) {
      console.log('[calendar-import-ui] staged loaded', {
        permissionStatus: permission.status ?? 'unknown',
        stagedCount: staged.length,
        activeItemsCount: staged.filter(isActiveReviewItem).length,
      });
    }
    setPermissionStatus(permission.status ?? 'unknown');
    setItems(staged);
    setSelectedIds((current) => {
      const activeIds = new Set(staged.filter(isActiveReviewItem).map(calendarItemKey));
      return new Set([...current].filter((id) => activeIds.has(id)));
    });
    setIsLoading(false);
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      void loadStagedItems();
    }, [loadStagedItems]),
  );

  async function startImport() {
    if (!userId || isImporting) return;
    if (__DEV__) {
      console.log('[calendar-import-ui] import button pressed', { hasUserId: Boolean(userId) });
    }
    setIsImporting(true);
    setMessage('');

    try {
      let permission = await getCalendarImportPermissionStatus();
      if (!permission.granted) {
        permission = await requestCalendarImportPermission();
      }

      setPermissionStatus(permission.status ?? 'unknown');
      if (!permission.granted) {
        setMessage("Calendar permission wasn't enabled.");
        return;
      }

      const result = await importUpcomingCalendarItems({ userId, days: importWindowDays });
      if (__DEV__) {
        console.log('[calendar-import-ui] import result', {
          ok: result.ok,
          reason: result.reason ?? null,
          importedCount: result.importedCount ?? null,
          stagedCount: result.stagedCount ?? null,
          returnedStagedCount: result.staged?.length ?? 0,
          activeItemsCount: (result.staged ?? []).filter(isActiveReviewItem).length,
          importWindowDays,
        });
      }
      setItems(result.staged ?? []);
      setSelectedIds(new Set());
      if (result.ok) {
        const count = Number(result.importedCount ?? 0);
        setMessage(count > 0 ? `${count} upcoming items ready to review.` : 'No upcoming calendar items found.');
      } else {
        setMessage('Could not import calendar items right now.');
      }
    } finally {
      setIsImporting(false);
    }
  }

  async function resetTestState() {
    if (!__DEV__ || !userId) return;
    const result = await resetCalendarImportTestState(userId);
    setSelectedIds(new Set());
    if (result.ok) {
      const staged = await getStagedCalendarImports(userId);
      setItems(staged);
      setMessage('Calendar import test state cleared.');
    } else {
      setMessage('Could not clear calendar import test state right now.');
    }
  }

  async function removeItem(item) {
    if (!userId) return;
    const next = await removeStagedCalendarImport(userId, item.id);
    const key = calendarItemKey(item);
    setItems(next);
    setSelectedIds((current) => {
      const nextSelected = new Set(current);
      nextSelected.delete(key);
      return nextSelected;
    });
    setMessage("Removed from DROME review. This won't delete it from your calendar.");
    trackEvent('calendar_import_item_removed', {
      suggested_type: item.suggested_type ?? 'pending',
    });
  }

  function toggleSelected(item) {
    if (!isSelectableReviewItem(item)) return;
    const key = calendarItemKey(item);
    setSelectedIds((current) => {
      const nextSelected = new Set(current);
      if (nextSelected.has(key)) {
        nextSelected.delete(key);
      } else {
        nextSelected.add(key);
      }
      if (__DEV__) console.log('[calendar-import] selected count', nextSelected.size);
      return nextSelected;
    });
  }

  function selectAllSafeSuggestions() {
    const selectableIds = selectableItems.map(calendarItemKey);
    setSelectedIds((current) => {
      const allSelected = selectableIds.length > 0 && selectableIds.every((id) => current.has(id));
      const nextSelected = allSelected ? new Set() : new Set(selectableIds);
      if (__DEV__) console.log('[calendar-import] select all count', nextSelected.size);
      return nextSelected;
    });
  }

  function startEditing(item) {
    setEditingId(calendarItemKey(item));
    setEditingTitle(String(item.title ?? ''));
    setEditingType(normalizeDromeType(item.suggested_type));
  }

  async function saveEdit(item) {
    if (!userId) return;
    const title = editingTitle.replace(/\s+/g, ' ').trim();
    if (!title) {
      setMessage('Add a title before saving this edit.');
      return;
    }
    const editedItem = { ...item, title };
    const suggestion = buildCalendarConversionSuggestion(editedItem, editingType ?? item.suggested_type);
    const next = await updateStagedCalendarImport(userId, item.id, {
      title,
      suggested_type: suggestion.type,
      suggestion_confidence: suggestion.confidence,
      suggestion_reason: suggestion.reason,
      suggested_payload: suggestion.payload,
      status: 'pending',
    });
    setItems(next);
    setEditingId(null);
    setEditingTitle('');
    setEditingType(null);
    setMessage('Calendar item updated for review.');
    trackEvent('calendar_import_type_selected', {
      suggested_type: suggestion.type,
      confidence: suggestion.confidence,
      reason: suggestion.reason,
    });
  }

  async function saveSuggestedItem(item) {
    const key = calendarItemKey(item);
    if (!userId || item.status === 'converted' || convertingIdsRef.current.has(key)) return;
    const suggestion = currentSuggestionForItem(item);
    const type = normalizeDromeType(suggestion.type);
    let attemptedPayload = null;

    try {
      convertingIdsRef.current.add(key);
      setConvertingIds((current) => new Set([...current, key]));
      let created = null;

      if (type === 'rhythm' && suggestion.payload.rhythm) {
        attemptedPayload = suggestion.payload.rhythm;
        if (__DEV__) {
          console.log('[calendar-import] creating rhythm from calendar item', {
            type,
            payload: attemptedPayload,
          });
        }
        created = await createRhythmFromDraft(attemptedPayload, {
          userId,
          source: 'calendar_import',
        });
      } else {
        // Dedicated reminder/window models can replace this task fallback later.
        attemptedPayload = prepareTaskDraftForSave(buildTaskDraftFromSuggestion(item, suggestion));
        if (!attemptedPayload) {
          setMessage('DROME could not prepare that item right now.');
          return null;
        }
        if (__DEV__) {
          console.log('[calendar-import] creating task from calendar item', {
            type,
            payload: attemptedPayload,
          });
        }
        created = await createTaskFromDraft(attemptedPayload, {
          userId,
          source: 'calendar_import',
        });
      }

      if (__DEV__) {
        console.log('[calendar-import] created entity result', created);
      }

      const createdEntityId = getCreatedEntityId(created);
      if (!createdEntityId) {
        if (__DEV__) {
          console.warn('[calendar-import] conversion returned no local entity id', {
            type,
            payload: attemptedPayload,
            created,
          });
        }
        setMessage('Saved item returned no id. Check dev logs.');
        return { ok: false };
      }

      const next = await updateStagedCalendarImport(userId, item.id, {
        status: 'converted',
        converted_type: type,
        drome_entity_id: createdEntityId,
        suggestion_confidence: suggestion.confidence,
        suggestion_reason: suggestion.reason,
        suggested_payload: suggestion.payload,
      });
      setItems(next);
      setSelectedIds((current) => {
        const nextSelected = new Set(current);
        nextSelected.delete(key);
        return nextSelected;
      });
      setMessage(type === 'rhythm' ? 'Rhythm saved.' : 'Added to DROME.');
      trackEvent('calendar_import_item_converted', {
        converted_type: type,
        confidence: suggestion.confidence,
        reason: suggestion.reason,
      });
      return { ok: true, type };
    } catch (error) {
      if (__DEV__) {
        console.warn('[calendar-import] conversion failed', {
          type,
          error: error?.message ?? error,
          payload: attemptedPayload ?? suggestion.payload,
        });
      }
      setMessage('Could not save that item right now.');
      return { ok: false };
    } finally {
      setConvertingIds((current) => {
        const nextConverting = new Set(current);
        nextConverting.delete(key);
        return nextConverting;
      });
      convertingIdsRef.current.delete(key);
    }
  }

  async function addSelectedItems() {
    if (selectedItems.length === 0 || isBulkAdding) return;
    const itemsToAdd = selectedItems.filter(isAddableSuggestion);
    if (itemsToAdd.length === 0) {
      setMessage('Choose a DROME type before adding selected items.');
      return;
    }

    setIsBulkAdding(true);
    let savedCount = 0;
    try {
      for (const item of itemsToAdd) {
        const result = await saveSuggestedItem(item);
        if (result?.ok) savedCount += 1;
      }
      const failedCount = itemsToAdd.length - savedCount;
      if (savedCount > 0 && failedCount > 0) {
        setMessage(`${savedCount} added. ${failedCount} still need review.`);
      } else {
        setMessage(savedCount > 0 ? `${savedCount} item${savedCount === 1 ? '' : 's'} added to DROME.` : 'Nothing was added.');
      }
    } finally {
      setIsBulkAdding(false);
    }
  }

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 22, paddingBottom: insets.bottom + 36 }]}
      showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <Pressable hitSlop={10} onPress={() => router.replace('/(app)/profile')} style={[styles.iconButton, { borderColor: colors.border }]}>
          <Feather name="chevron-left" size={20} color={colors.text} />
        </Pressable>
        <Text style={[styles.kicker, { color: colors.textMuted }]}>Calendar import</Text>
        <View style={styles.iconSpacer} />
      </View>

      <Text style={[styles.title, { color: colors.text }]}>Turn calendar items into action</Text>
      <Text style={[styles.subtitle, { color: colors.textMuted }]}>
        Review before DROME saves anything. Calendar item details stay on your device.
      </Text>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardTitle, { color: colors.text }]}>Import upcoming items</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          DROME reads a small upcoming slice and suggests what might become a task, rhythm, reminder, or work window.
        </Text>
        <View style={styles.windowBlock}>
          <Text style={[styles.windowTitle, { color: colors.text }]}>How far ahead should DROME look?</Text>
          <Text style={[styles.windowCopy, { color: colors.textMuted }]}>
            Shorter windows are cleaner. Longer windows help with exams and deadlines.
          </Text>
          <View style={styles.windowOptions}>
            {IMPORT_WINDOW_OPTIONS.map((days) => {
              const selected = importWindowDays === days;
              return (
                <Pressable
                  key={days}
                  disabled={isImporting}
                  onPress={() => setImportWindowDays(days)}
                  style={[
                    styles.windowOption,
                    {
                      borderColor: selected ? colors.text : colors.border,
                      backgroundColor: selected ? colors.text : colors.background,
                      opacity: isImporting ? 0.7 : 1,
                    },
                  ]}>
                  <Text style={[styles.windowOptionText, { color: selected ? colors.background : colors.text }]}>
                    {days} days
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.windowCopy, { color: colors.textMuted }]}>Nothing is saved until you review it.</Text>
        </View>
        <Pressable
          disabled={isImporting}
          onPress={startImport}
          style={[styles.primaryButton, { backgroundColor: colors.text, opacity: isImporting ? 0.7 : 1 }]}>
          {isImporting ? (
            <ActivityIndicator color={colors.background} />
          ) : (
            <Text style={[styles.primaryButtonText, { color: colors.background }]}>
              {permissionStatus === 'granted' ? 'Import calendar items' : 'Allow calendar import'}
            </Text>
          )}
        </Pressable>
        {__DEV__ ? (
          <Pressable
            disabled={isImporting}
            onPress={resetTestState}
            style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}>
            <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Reset calendar import test state</Text>
          </Pressable>
        ) : null}
        {message ? <Text style={[styles.message, { color: colors.textMuted }]}>{message}</Text> : null}
      </View>

      <View style={styles.reviewHeader}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Review</Text>
        <Text style={[styles.reviewCount, { color: colors.textMuted }]}>
          {activeItems.length} waiting
        </Text>
      </View>

      {activeItems.length > 0 ? (
        <View style={[styles.bulkCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            Nothing is saved until you choose. Add one item, or select a few that look right.
          </Text>
          <View style={styles.bulkActions}>
            <Pressable
              onPress={selectAllSafeSuggestions}
              disabled={selectableItems.length === 0}
              style={[styles.selectAllButton, { borderColor: colors.border, backgroundColor: colors.background, opacity: selectableItems.length ? 1 : 0.55 }]}>
              <Feather
                name={allSelectableSelected ? 'check-square' : someSelectableSelected ? 'minus-square' : 'square'}
                size={18}
                color={allSelectableSelected || someSelectableSelected ? colors.text : colors.textMuted}
              />
              <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Select all</Text>
            </Pressable>
            <Pressable
              disabled={selectedItems.length === 0 || isBulkAdding}
              onPress={addSelectedItems}
              style={[
                styles.secondaryButton,
                {
                  borderColor: selectedItems.length ? colors.text : colors.border,
                  backgroundColor: selectedItems.length ? colors.text : colors.background,
                  opacity: selectedItems.length && !isBulkAdding ? 1 : 0.55,
                },
              ]}>
              <Text style={[styles.secondaryButtonText, { color: selectedItems.length ? colors.background : colors.textMuted }]}>
                {isBulkAdding
                  ? 'Adding selected...'
                  : selectedItems.length > 0
                    ? `Add ${selectedItems.length} selected`
                    : 'Add selected to DROME'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {isLoading ? (
        <ActivityIndicator color={colors.accent} />
      ) : activeItems.length === 0 ? (
        <View style={[styles.emptyCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            {items.length === 0
              ? 'Import upcoming calendar items when you are ready. Nothing becomes a DROME item until you review it.'
              : "You're clear. No calendar items waiting for review."}
          </Text>
        </View>
      ) : (
        activeItems.map((item) => {
          const itemKey = calendarItemKey(item);
          const selected = selectedIds.has(itemKey);
          const converting = convertingIds.has(itemKey);
          const suggestedTitle = suggestedActionTitle(item);
          const selectable = isSelectableReviewItem(item);
          return (
          <View key={itemKey} style={[styles.reviewCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.cardTopRow}>
              <View style={styles.pillRow}>
                <Text style={[styles.itemTypePill, { color: colors.textMuted, borderColor: colors.border }]}>
                  {itemTypeLabel(item.itemType ?? item.item_type)}
                </Text>
                <Text style={[styles.typePill, { color: colors.textMuted, borderColor: colors.border }]}>
                  {suggestionLabel(item)}
                </Text>
              </View>
              <Text style={[styles.statusText, { color: colors.textMuted }]}>{statusCopy(item.status)}</Text>
            </View>
            <Pressable
              disabled={!selectable}
              onPress={() => toggleSelected(item)}
              hitSlop={8}
              style={[styles.selectRow, { opacity: selectable ? 1 : 0.55 }]}>
              <Feather
                name={selected ? 'check-square' : 'square'}
                size={18}
                color={selected ? colors.text : colors.textMuted}
              />
              <Text style={[styles.selectText, { color: colors.textMuted }]}>
                {selectable ? 'Select for bulk add' : 'Calendar-only review'}
              </Text>
            </Pressable>
            {editingId === itemKey ? (
              <View style={styles.editBlock}>
                <TextInput
                  value={editingTitle}
                  onChangeText={setEditingTitle}
                  placeholder="Calendar item title"
                  placeholderTextColor={colors.textMuted}
                  style={[
                    styles.editInput,
                    { borderColor: colors.border, color: colors.text, backgroundColor: colors.background },
                  ]}
                />
                <View style={styles.editActions}>
                  <Pressable
                    onPress={() => saveEdit(item)}
                    style={[styles.smallButton, { borderColor: colors.text, backgroundColor: colors.text }]}>
                    <Text style={[styles.smallButtonText, { color: colors.background }]}>Save edit</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setEditingId(null);
                      setEditingTitle('');
                      setEditingType(null);
                    }}
                    style={[styles.smallButton, { borderColor: colors.border, backgroundColor: colors.background }]}>
                    <Text style={[styles.smallButtonText, { color: colors.text }]}>Cancel</Text>
                  </Pressable>
                </View>
                <View style={styles.editSuggestionBlock}>
                  <Text style={[styles.editLabel, { color: colors.textMuted }]}>Edit suggestion</Text>
                  <View style={styles.typeRow}>
                    {TYPE_OPTIONS.map((type) => {
                      const active = normalizeDromeType(editingType) === type;
                      return (
                        <Pressable
                          key={type}
                          onPress={() => setEditingType(type)}
                          style={[
                            styles.typeChip,
                            {
                              borderColor: active ? colors.text : colors.border,
                              backgroundColor: active ? colors.text : colors.background,
                            },
                          ]}>
                          <Text style={[styles.typeChipText, { color: active ? colors.background : colors.text }]}>
                            {typeOptionLabel(type)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </View>
            ) : (
              <View style={styles.titleRow}>
                <Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>
                <Pressable onPress={() => startEditing(item)} hitSlop={8} style={[styles.editIconButton, { borderColor: colors.border }]}>
                  <Text style={[styles.editText, { color: colors.text }]}>Edit suggestion</Text>
                </Pressable>
              </View>
            )}
            <Text style={[styles.itemTime, { color: colors.textMuted }]}>
              {formatDateTime(item.start_at, item.all_day)}
            </Text>
            {item.is_recurring ? (
              <Text style={[styles.itemMeta, { color: colors.textMuted }]}>Recurring item</Text>
            ) : null}
            {item.suggestion_reason ? (
              <Text style={[styles.itemMeta, { color: colors.textMuted }]}>Reason: {reasonCopy(item.suggestion_reason)}</Text>
            ) : null}
            {suggestedTitle ? (
              <Text style={[styles.itemMeta, { color: colors.textMuted }]}>Suggested: {suggestedTitle}</Text>
            ) : null}
            <Text style={[styles.bodyText, { color: colors.textMuted }]}>
              {actionCopy(item)}
            </Text>
            {item.status !== 'converted' ? (
              <View style={styles.actionRow}>
                {isAddableSuggestion(item) ? (
                  <Pressable
                    disabled={converting}
                    onPress={() => saveSuggestedItem(item)}
                    style={[
                      styles.secondaryButton,
                      { borderColor: colors.text, backgroundColor: colors.text, opacity: converting ? 0.7 : 1 },
                    ]}>
                    <Text style={[styles.secondaryButtonText, { color: colors.background }]}>
                      {converting ? 'Adding...' : addButtonLabel(item)}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => removeItem(item)}
                  style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}>
                  <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Remove from review</Text>
                </Pressable>
                <Text style={[styles.removeNote, { color: colors.textMuted }]}>
                  Removing this will not delete it from your calendar.
                </Text>
              </View>
            ) : null}
          </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 20 },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 24,
  },
  iconButton: {
    alignItems: 'center',
    borderRadius: 18,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  iconSpacer: { width: 36 },
  kicker: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 30,
    lineHeight: 36,
  },
  subtitle: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 20,
    marginTop: 10,
    marginBottom: 18,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 16,
    padding: 15,
  },
  cardTitle: {
    fontFamily: fonts.display,
    fontSize: 20,
    marginBottom: 8,
  },
  bodyText: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 19,
  },
  windowBlock: {
    gap: 8,
    marginTop: 14,
  },
  windowTitle: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
  },
  windowCopy: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 17,
  },
  windowOptions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  windowOption: {
    alignItems: 'center',
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 36,
    paddingHorizontal: 12,
  },
  windowOptionText: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
  },
  primaryButton: {
    alignItems: 'center',
    borderRadius: 14,
    height: 44,
    justifyContent: 'center',
    marginTop: 14,
  },
  primaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
  devButton: {
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    marginTop: 10,
    minHeight: 42,
    paddingHorizontal: 10,
  },
  message: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
  },
  reviewHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionTitle: {
    fontFamily: fonts.display,
    fontSize: 22,
  },
  reviewCount: {
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
  },
  bulkCard: {
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 12,
    padding: 15,
  },
  bulkActions: {
    gap: 10,
    marginTop: 12,
  },
  selectAllButton: {
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    minHeight: 42,
    paddingHorizontal: 10,
  },
  reviewCard: {
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 12,
    padding: 15,
  },
  cardTopRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 10,
  },
  pillRow: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  itemTypePill: {
    borderRadius: 999,
    borderWidth: 1,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    overflow: 'hidden',
    paddingHorizontal: 9,
    paddingVertical: 5,
    textTransform: 'uppercase',
  },
  typePill: {
    borderRadius: 999,
    borderWidth: 1,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    overflow: 'hidden',
    paddingHorizontal: 9,
    paddingVertical: 5,
    textTransform: 'uppercase',
  },
  statusText: {
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  selectRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    marginBottom: 10,
  },
  selectText: {
    fontFamily: fonts.mono,
    fontSize: 12,
  },
  itemTitle: {
    flex: 1,
    fontFamily: fonts.display,
    fontSize: 21,
    lineHeight: 27,
  },
  titleRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 10,
  },
  editIconButton: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  editText: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    fontWeight: '600',
  },
  editBlock: {
    gap: 10,
  },
  editInput: {
    borderRadius: 12,
    borderWidth: 1,
    fontFamily: fonts.mono,
    fontSize: 14,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  editActions: {
    flexDirection: 'row',
    gap: 8,
  },
  editSuggestionBlock: {
    gap: 8,
    marginTop: 2,
  },
  editLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  smallButton: {
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: 8,
  },
  smallButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  itemTime: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 18,
    marginTop: 8,
  },
  itemMeta: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 8,
    marginTop: 2,
  },
  actionRow: {
    flexDirection: 'column',
    gap: 10,
    marginTop: 14,
  },
  typeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
    marginTop: 12,
  },
  typeChip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  typeChipText: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    fontWeight: '600',
  },
  secondaryButton: {
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 42,
    paddingHorizontal: 10,
  },
  secondaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
    textAlign: 'center',
  },
  removeNote: {
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
  },
});
