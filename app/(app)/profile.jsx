import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CoachMarkTour from '@/components/CoachMarkTour';
import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { trackEvent } from '@/utils/analytics';
import { useAuth } from '@/utils/AuthContext';
import { refreshBehavioralProfile } from '@/utils/behavioralProfile';
import { getLocalBehavioralEvents } from '@/utils/behavioralEvents';
import { prewarmBreakdownCache } from '@/utils/cachePrewarm';
import { resetFirstUseTipsForDev } from '@/utils/firstUseTips';
import {
  buildNearbyReminderOpportunity,
  disableLocationContext,
  enableLocationContext,
  getLocationContextSettings,
  getNearbyReminderCandidates,
  runNearbyReminderCheck,
} from '@/utils/locationContext';
import { getLocalItems, LOCAL_COLLECTIONS, materializeLocalItem } from '@/utils/localStore';
import { scheduleDevTestReminder } from '@/utils/notifications';
import { refreshSmartReminders } from '@/utils/smartReminders';
import { getPremiumStatus, getRevenueCatDebugInfo } from '@/utils/subscription';
import { forceSyncNow, getSyncStatus, subscribeToSyncStatus } from '@/utils/syncStatus';

function formatLastSync(value) {
  if (!value) return 'Not synced yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not synced yet';
  const diffMinutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes === 1) return '1 min ago';
  if (diffMinutes < 60) return `${diffMinutes} min ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours === 1) return '1 hour ago';
  if (diffHours < 24) return `${diffHours} hours ago`;
  const diffDays = Math.floor(diffHours / 24);
  return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
}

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
  const [behavioralProfileStatus, setBehavioralProfileStatus] = useState('');
  const [behavioralEventStatus, setBehavioralEventStatus] = useState('');
  const [tipResetStatus, setTipResetStatus] = useState('');
  const [locationSettings, setLocationSettings] = useState(null);
  const [locationStatus, setLocationStatus] = useState('');
  const [nearbyCandidateStatus, setNearbyCandidateStatus] = useState('');
  const [syncStatus, setSyncStatus] = useState(null);
  const [devSyncStatus, setDevSyncStatus] = useState('');
  const [prewarmStatus, setPrewarmStatus] = useState('');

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
    let isMounted = true;
    async function loadLocationContext() {
      const settings = await getLocationContextSettings();
      if (isMounted) {
        setLocationSettings(settings);
      }
    }

    void loadLocationContext();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    void getSyncStatus().then((status) => {
      if (isMounted) setSyncStatus(status);
    });
    const unsubscribe = subscribeToSyncStatus((status) => {
      if (isMounted) setSyncStatus(status);
    });
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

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

  async function resetTips() {
    const result = await resetFirstUseTipsForDev();
    setTipResetStatus(result.ok ? 'Tips reset' : 'Reset unavailable');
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
    const scheduledCount = Number(result.taskScheduled ?? 0) + Number(result.rhythmScheduled ?? 0);
    const cooldownCount = Number(result.cooldownCount ?? 0);
    setSmartReminderStatus(
      result.ok
        ? cooldownCount > 0
          ? `${scheduledCount} scheduled, ${cooldownCount} cooling`
          : `${scheduledCount} scheduled`
        : 'Refresh unavailable',
    );
  }

  async function refreshDevBehavioralProfile() {
    if (!userId) {
      setBehavioralProfileStatus('Sign in first');
      return;
    }

    const result = await refreshBehavioralProfile(userId);
    setBehavioralProfileStatus(
      result?.profile
        ? `${Number(result.profile.completed_task_count ?? 0)} completed`
        : 'Refresh unavailable',
    );
  }

  async function showBehavioralEventCount() {
    if (!userId) {
      setBehavioralEventStatus('Sign in first');
      return;
    }
    const events = await getLocalBehavioralEvents(userId, 1000);
    setBehavioralEventStatus(`${events.length} local events`);
  }

  async function syncNow() {
    setDevSyncStatus('Syncing...');
    const result = await forceSyncNow('manual');
    if (result.status) {
      setSyncStatus(result.status);
    } else {
      setSyncStatus(await getSyncStatus());
    }

    if (result.ok) {
      setDevSyncStatus('Synced');
    } else if (result.reason === 'offline') {
      setDevSyncStatus('Offline');
    } else if (result.reason === 'already_syncing') {
      setDevSyncStatus('Already syncing');
    } else {
      setDevSyncStatus('Sync unavailable');
    }
  }

  async function prewarmCacheNow() {
    setPrewarmStatus('Prewarming...');
    const result = await prewarmBreakdownCache({ force: true, source: 'dev' });
    setPrewarmStatus(result.ok ? `Prewarmed ${result.count ?? 0}` : 'Prewarm unavailable');
  }

  async function enableNearbyReminders() {
    Alert.alert(
      'Enable nearby reminders?',
      'DROME uses your location only to find useful moments for tasks like groceries, pharmacy, gym, or library. You can turn this off anytime.',
      [
        { text: 'Not now', style: 'cancel' },
        {
          text: 'Enable',
          onPress: async () => {
            const settings = await enableLocationContext();
            setLocationSettings(settings);
            setLocationStatus(
              settings.enabled ? 'Nearby reminders enabled.' : "Location permission wasn't enabled.",
            );
          },
        },
      ],
    );
  }

  async function turnOffNearbyReminders() {
    const settings = await disableLocationContext();
    setLocationSettings(settings);
    setLocationStatus('Nearby reminders are off.');
  }

  async function testNearbyCandidates() {
    if (!userId) {
      setNearbyCandidateStatus('Sign in first');
      return;
    }

    const localTasks = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId);
    const candidates = await getNearbyReminderCandidates(
      localTasks.map(materializeLocalItem).filter(Boolean),
    );
    trackEvent('nearby_candidates_tested', {
      candidate_count: candidates.length,
    });
    setNearbyCandidateStatus(`${candidates.length} nearby candidates found`);
  }

  async function testNearbyReminder(category, placeName) {
    if (!userId) {
      setNearbyCandidateStatus('Sign in first');
      return;
    }

    const localTasks = await getLocalItems(LOCAL_COLLECTIONS.tasks, userId);
    const opportunity = buildNearbyReminderOpportunity({
      category,
      placeName,
      source: 'manual_test',
    });
    const result = await runNearbyReminderCheck({
      tasks: localTasks.map(materializeLocalItem).filter(Boolean),
      opportunity,
    });

    const messages = {
      disabled: 'Nearby reminders off',
      permission_needed: 'Permission needed',
      no_match: 'No matching task',
      throttled: 'Nearby reminder paused',
      invalid_opportunity: 'Test unavailable',
    };
    setNearbyCandidateStatus(result.ok ? 'Nearby reminder sent' : messages[result.reason] ?? 'Reminder unavailable');
  }

  const isPremiumUser = premiumStatus?.isPremium === true;
  const pendingSyncCount = syncStatus
    ? Number(syncStatus.pendingTasks ?? 0) +
      Number(syncStatus.pendingEvents ?? 0) +
      Number(syncStatus.pendingCorrections ?? 0) +
      Number(syncStatus.pendingCacheWrites ?? 0) +
      Number(syncStatus.pendingFlowStates ?? 0) +
      Number(syncStatus.pendingRhythms ?? 0)
    : 0;
  const lastSyncLabel = formatLastSync(syncStatus?.lastSyncAt);
  const passiveSyncStatus = syncStatus?.lastError
    ? 'Pending changes will sync automatically'
    : pendingSyncCount > 0
      ? 'Pending changes will sync automatically'
      : syncStatus?.lastSyncAt
        ? 'Synced recently'
        : 'Waiting for automatic sync';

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
          {premiumStatus
            ? isPremiumUser
              ? 'Current plan: Premium'
              : 'Current plan: Free'
            : 'Checking status...'}
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          {isPremiumUser
            ? 'Premium active. Private CIRCLE hosting and advanced accountability features are available on this account.'
            : 'Free plan. Upgrade when you are ready to host private CIRCLE rooms and use deeper execution support.'}
        </Text>
        {premiumStatus && !isPremiumUser ? (
          <Pressable
            style={[styles.primaryButton, { backgroundColor: colors.text }]}
            onPress={() => {
              trackEvent('premium_upgrade_tapped', { source: 'profile' });
              router.push({ pathname: '/paywall', params: { source: 'profile' } });
            }}>
            <Text style={[styles.primaryButtonText, { color: colors.background }]}>See Premium</Text>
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

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>Sync</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          DROME saves changes on this device and syncs automatically when you are online.
        </Text>
        <Text style={[styles.debugMeta, { color: colors.textMuted, marginTop: 10 }]}>
          {passiveSyncStatus}
        </Text>
      </View>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>Calendar import</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          Turn upcoming calendar items into tasks, rhythms, or reminders after you review them.
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted, marginTop: 8 }]}>
          Review before DROME saves anything. Event details stay on your device.
        </Text>
        <Pressable
          style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}
          onPress={() => router.push('/calendar-import')}>
          <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Import from calendar</Text>
        </Pressable>
      </View>

      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.cardLabel, { color: colors.textMuted }]}>Nearby reminders</Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          Let DROME nudge you when a task becomes easier to do nearby.
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted, marginTop: 8 }]}>
          DROME only uses this to find useful moments. You can turn it off anytime.
        </Text>
        <Pressable
          style={[styles.secondaryButton, { borderColor: colors.border, backgroundColor: colors.background }]}
          onPress={locationSettings?.enabled ? turnOffNearbyReminders : enableNearbyReminders}>
          <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
            {locationSettings?.enabled ? 'Turn off nearby reminders' : 'Enable nearby reminders'}
          </Text>
        </Pressable>
        {locationStatus ? (
          <Text style={[styles.debugMeta, { color: colors.textMuted }]}>{locationStatus}</Text>
        ) : null}
      </View>

      <CoachMarkTour
        tourKey="nearby_reminders"
        steps={[
          {
            targetLabel: 'Nearby reminders',
            title: 'Useful moments.',
            body: 'DROME can nudge you when a task becomes easier to do nearby.',
            placement: 'center',
          },
          {
            targetLabel: 'Enable nearby reminders',
            title: 'You control it.',
            body: 'Turn it on or off anytime. DROME only uses it to find helpful moments.',
            placement: 'bottom',
          },
        ]}
      />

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
                  onPress={resetTips}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {tipResetStatus || 'Reset first-use tips'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={refreshDevSmartReminders}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {smartReminderStatus || 'Refresh smart reminders'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={refreshDevBehavioralProfile}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {behavioralProfileStatus || 'Refresh behavioral profile'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={showBehavioralEventCount}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {behavioralEventStatus || 'Show behavioral event count'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={syncNow}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {devSyncStatus || 'Force sync now'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={prewarmCacheNow}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {prewarmStatus || 'Prewarm cache now'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={testNearbyCandidates}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>
                    {nearbyCandidateStatus || 'Test nearby candidates'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={() => testNearbyReminder('groceries', 'a grocery store')}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>Test grocery nearby reminder</Text>
                </Pressable>
                <Pressable
                  style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
                  onPress={() => testNearbyReminder('gym', 'a gym')}>
                  <Text style={[styles.devButtonText, { color: colors.text }]}>Test gym nearby reminder</Text>
                </Pressable>
              </View>
              <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
                Last synced: {lastSyncLabel}
              </Text>
              <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
                Pending changes: {pendingSyncCount}
              </Text>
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
    flexDirection: 'column',
    gap: 10,
    marginTop: 14,
  },
  devButton: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    width: '100%',
  },
  devButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
    textAlign: 'center',
  },
});
