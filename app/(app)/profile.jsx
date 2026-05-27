import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import { getLocalItems, LOCAL_COLLECTIONS, materializeLocalItem } from '@/utils/localStore';
import { scheduleDevTestReminder } from '@/utils/notifications';
import { refreshSmartReminders } from '@/utils/smartReminders';
import { getPremiumStatus, getRevenueCatDebugInfo } from '@/utils/subscription';

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const userEmail = user?.email ?? null;
  const [premiumStatus, setPremiumStatus] = useState(null);
  const [developerOpen, setDeveloperOpen] = useState(false);
  const [revenueCatDebug, setRevenueCatDebug] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [testReminderStatus, setTestReminderStatus] = useState('');
  const [smartReminderStatus, setSmartReminderStatus] = useState('');

  useEffect(() => {
    let isMounted = true;

    async function loadProfileData() {
      if (!userId) {
        return;
      }
      const nextPremiumStatus = await getPremiumStatus(userId);
      if (!isMounted) return;
      setPremiumStatus(nextPremiumStatus);
    }

    void loadProfileData();
    return () => {
      isMounted = false;
    };
  }, [userId]);

  useEffect(() => {
    if (!__DEV__ || !developerOpen) {
      return undefined;
    }

    let isMounted = true;
    async function loadRevenueCatDebug() {
      const nextDebugInfo = await getRevenueCatDebugInfo({ id: userId, email: userEmail });
      if (isMounted) {
        setRevenueCatDebug(nextDebugInfo);
      }
    }

    void loadRevenueCatDebug();
    return () => {
      isMounted = false;
    };
  }, [developerOpen, userEmail, userId]);

  async function copyRevenueCatId() {
    const appUserID = revenueCatDebug?.appUserID;
    if (!appUserID) return;
    await Clipboard.setStringAsync(appUserID);
    setCopyStatus('Copied');
  }

  async function sendTestReminder() {
    const result = await scheduleDevTestReminder();
    setTestReminderStatus(result.ok ? 'Reminder scheduled' : 'Reminder unavailable');
  }

  async function refreshDevSmartReminders() {
    if (!userId) {
      setSmartReminderStatus('Sign in first');
      return;
    }

    const [localTasks, localRhythms] = await Promise.all([
      getLocalItems(LOCAL_COLLECTIONS.tasks, userId),
      getLocalItems(LOCAL_COLLECTIONS.rhythms, userId),
    ]);
    const result = await refreshSmartReminders({
      tasks: localTasks.map(materializeLocalItem).filter(Boolean),
      rhythms: localRhythms.map(materializeLocalItem).filter(Boolean),
    });
    setSmartReminderStatus(
      result.ok
        ? `${result.taskScheduled + result.rhythmScheduled} scheduled`
        : 'Refresh unavailable',
    );
  }

  const isPremiumUser = premiumStatus?.isPremium === true;

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 36 }]}
      showsVerticalScrollIndicator={false}>
      <Text style={[styles.label, { color: colors.textMuted }]}>Profile</Text>
      <Text style={[styles.title, { color: colors.text }]}>Account</Text>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>Signed in as</Text>
        <Text style={[styles.primaryText, { color: colors.text }]}>{userEmail ?? 'DROME account'}</Text>
      </View>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>Subscription</Text>
        <Text style={[styles.primaryText, { color: colors.text }]}>
          {premiumStatus ? (isPremiumUser ? 'Premium active' : 'Free plan') : 'Checking status...'}
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          {isPremiumUser ? 'Premium features are available on this account.' : 'Upgrade when you want voice, attachments, and AI assists.'}
        </Text>
        {!isPremiumUser ? (
          <Pressable
            style={[styles.primaryButton, { backgroundColor: colors.text }]}
            onPress={() => router.push('/paywall')}>
            <Text style={[styles.primaryButtonText, { color: colors.background }]}>View Premium</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>App</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>DROME keeps progress focused on returning with less pressure.</Text>
        <Pressable
          style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}
          onPress={() => router.push('/insights')}>
          <Text style={[styles.secondaryButtonText, { color: colors.text }]}>View Insights</Text>
        </Pressable>
      </View>

      {__DEV__ ? (
        <View style={[styles.devPanel, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Pressable style={styles.devHeader} onPress={() => setDeveloperOpen((open) => !open)}>
            <Text style={[styles.devPanelLabel, { color: colors.textMuted }]}>Developer tools</Text>
            <Text style={[styles.devPanelLabel, { color: colors.textMuted }]}>{developerOpen ? 'Hide' : 'Show'}</Text>
          </Pressable>
          {developerOpen ? (
            <>
              <Text selectable style={[styles.debugLine, { color: colors.text }]}>
                RevenueCat ID: {revenueCatDebug?.appUserID ?? 'Loading...'}
              </Text>
              <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
                Premium active: {revenueCatDebug?.isPremiumActive ? 'Yes' : 'No'}
              </Text>
              <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
                Premium source: {revenueCatDebug?.premiumSource ?? premiumStatus?.premiumSource ?? 'Unknown'}
              </Text>
              <View style={styles.devActions}>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={() => router.push('/paywall')}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>Open Paywall</Text>
                </Pressable>
                <Pressable
                  disabled={!revenueCatDebug?.appUserID}
                  style={[
                    styles.devButton,
                    {
                      borderColor: colors.border,
                      backgroundColor: colors.background,
                      opacity: revenueCatDebug?.appUserID ? 1 : 0.45,
                    },
                  ]}
                  onPress={copyRevenueCatId}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>{copyStatus || 'Copy ID'}</Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={sendTestReminder}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {testReminderStatus || 'Test reminder'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={refreshDevSmartReminders}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {smartReminderStatus || 'Refresh smart reminders'}
                  </Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 20 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title: { fontFamily: fonts.display, fontSize: 28, marginBottom: 18 },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    marginBottom: 12,
  },
  cardLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.8,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  primaryText: {
    fontFamily: fonts.display,
    fontSize: 20,
    marginBottom: 6,
  },
  bodyText: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 19,
  },
  primaryButton: {
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
  },
  primaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
  secondaryButton: {
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
  },
  secondaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
  devPanel: {
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 10,
    padding: 14,
  },
  devHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  devPanelLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  debugLine: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 18,
    marginTop: 12,
    marginBottom: 8,
  },
  debugMeta: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 4,
  },
  devActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 12,
  },
  devButton: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
});
