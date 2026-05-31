import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import {
  getCalendarImportPermissionStatus,
  getStagedCalendarImports,
  importUpcomingCalendarItems,
  requestCalendarImportPermission,
  updateStagedCalendarImport,
} from '@/utils/calendarImport';
import { trackEvent } from '@/utils/analytics';

const TYPE_LABELS = {
  task: 'Likely task',
  rhythm: 'Likely rhythm',
  reminder: 'Prep reminder',
  execution_window: 'Execution window',
  ignore: 'Probably ignore',
  pending: 'Needs review',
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
  if (status === 'ignored') return 'Ignored for now';
  if (status === 'converted') return 'Saved to DROME';
  return 'Pending review';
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

  const pendingItems = useMemo(() => items.filter((item) => item.status !== 'ignored'), [items]);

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
    setPermissionStatus(permission.status ?? 'unknown');
    setItems(staged);
    setIsLoading(false);
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      void loadStagedItems();
    }, [loadStagedItems]),
  );

  async function startImport() {
    if (!userId || isImporting) return;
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

      const result = await importUpcomingCalendarItems({ userId, days: 14 });
      setItems(result.staged ?? []);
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

  async function setItemStatus(item, status) {
    if (!userId) return;
    const next = await updateStagedCalendarImport(userId, item.id, { status });
    setItems(next);
    trackEvent('calendar_import_item_reviewed', {
      status,
      suggested_type: item.suggested_type ?? 'pending',
    });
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
        Review before DROME saves anything. Event details stay on your device.
      </Text>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardTitle, { color: colors.text }]}>Import upcoming items</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          DROME reads a small upcoming slice and suggests what might become a task, rhythm, reminder, or work window.
        </Text>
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
        {message ? <Text style={[styles.message, { color: colors.textMuted }]}>{message}</Text> : null}
      </View>

      <View style={styles.reviewHeader}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>Review</Text>
        <Text style={[styles.reviewCount, { color: colors.textMuted }]}>
          {pendingItems.length} pending
        </Text>
      </View>

      {isLoading ? (
        <ActivityIndicator color={colors.accent} />
      ) : items.length === 0 ? (
        <View style={[styles.emptyCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            Import upcoming calendar items when you are ready. Nothing becomes a DROME item until you review it.
          </Text>
        </View>
      ) : (
        items.map((item) => (
          <View key={item.id} style={[styles.reviewCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.cardTopRow}>
              <Text style={[styles.typePill, { color: colors.textMuted, borderColor: colors.border }]}>
                {TYPE_LABELS[item.suggested_type] ?? TYPE_LABELS.pending}
              </Text>
              <Text style={[styles.statusText, { color: colors.textMuted }]}>{statusCopy(item.status)}</Text>
            </View>
            <Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>
            <Text style={[styles.itemTime, { color: colors.textMuted }]}>
              {formatDateTime(item.start_at, item.all_day)}
            </Text>
            {item.is_recurring ? (
              <Text style={[styles.itemMeta, { color: colors.textMuted }]}>Recurring item</Text>
            ) : null}
            <Text style={[styles.bodyText, { color: colors.textMuted }]}>
              Keep this staged for conversion later, or ignore what does not need action.
            </Text>
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => setItemStatus(item, 'pending')}
                style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}>
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Keep pending</Text>
              </Pressable>
              <Pressable
                onPress={() => setItemStatus(item, 'ignored')}
                style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}>
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Ignore for now</Text>
              </Pressable>
            </View>
          </View>
        ))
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
  reviewCard: {
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 12,
    padding: 15,
  },
  cardTopRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 10,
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
  itemTitle: {
    fontFamily: fonts.display,
    fontSize: 21,
    lineHeight: 27,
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
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  secondaryButton: {
    alignItems: 'center',
    borderRadius: 14,
    borderWidth: 1,
    flex: 1,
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
});
