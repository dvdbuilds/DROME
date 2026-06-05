import { Feather } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CoachMarkTour from '@/components/CoachMarkTour';
import { useAuth } from '@/utils/AuthContext';
import { trackEvent } from '@/utils/analytics';
import {
  createCircleRoom,
  getPublicCircleRoomCounts,
  joinCircleRoomByCode,
  joinPublicCircleRoom,
} from '@/utils/circle';
import { ensureDisplayName } from '@/utils/profile';
import { isPremium } from '@/utils/subscription';

const UI = {
  bg: '#030508',
  panel: 'rgba(16, 22, 32, 0.92)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.12)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.62)',
  faint: 'rgba(244, 247, 255, 0.38)',
  blue: '#86B7FF',
  cta: '#EDF4FF',
};

const PUBLIC_ROOMS = [
  {
    roomType: 'study_sprint',
    title: 'Study Sprint',
    duration: '25 min',
    copy: 'Quick lock-in with others.',
  },
  {
    roomType: 'deep_work',
    title: 'Deep Work',
    duration: '45 min',
    copy: 'Stay with one thing.',
  },
  {
    roomType: 'night_grind',
    title: 'Night Grind',
    duration: '60 min',
    copy: 'For late focused work.',
  },
];

const DURATION_OPTIONS = [25, 45, 60];
const DEFAULT_PUBLIC_COUNTS = {
  study_sprint: { activeCount: 0, roomCount: 0, label: 'Quiet room' },
  deep_work: { activeCount: 0, roomCount: 0, label: 'Quiet room' },
  night_grind: { activeCount: 0, roomCount: 0, label: 'Quiet room' },
};

function normalizeInviteCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[\s-]+/g, '').replace(/[^A-Z0-9]/g, '');
}

export default function CircleScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [mode, setMode] = useState(null);
  const [roomName, setRoomName] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [inviteCode, setInviteCode] = useState('');
  const [message, setMessage] = useState(null);
  const [isWorking, setIsWorking] = useState(false);
  const [publicCounts, setPublicCounts] = useState(DEFAULT_PUBLIC_COUNTS);
  const [isCheckingRooms, setIsCheckingRooms] = useState(false);
  const isCircleFocusedRef = useRef(false);
  const isWorkingRef = useRef(false);
  const publicCountsRequestRef = useRef(0);

  const canCreate = useMemo(() => roomName.trim().length > 0, [roomName]);

  function goBackSafely() {
    if (typeof router.canGoBack === 'function' && router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(app)');
    }
  }

  function showHostingGate(source = 'circle_private_hosting') {
    trackEvent('circle_hosting_gate_shown');
    trackEvent('premium_gate_shown', {
      source,
      feature_gate: 'circle_private_hosting',
    });
    setMode('hosting_gate');
  }

  function beginWork() {
    if (isWorkingRef.current) return false;
    isWorkingRef.current = true;
    setIsWorking(true);
    return true;
  }

  function endWork() {
    isWorkingRef.current = false;
    setIsWorking(false);
  }

  useEffect(() => {
    trackEvent('circle_opened');
  }, []);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      async function checkProfile() {
        try {
          const profile = await ensureDisplayName();
          if (!cancelled && !profile) {
            trackEvent('circle_profile_required', { source: 'circle_open' });
            router.replace({ pathname: '/profile-setup', params: { returnTo: '/circle' } });
          }
        } catch {
          if (!cancelled) {
            trackEvent('circle_profile_required', { source: 'circle_open' });
            router.replace({ pathname: '/profile-setup', params: { returnTo: '/circle' } });
          }
        }
      }
      void checkProfile();
      return () => {
        cancelled = true;
      };
    }, [router]),
  );

  const loadPublicCounts = useCallback(async () => {
    const requestId = publicCountsRequestRef.current + 1;
    publicCountsRequestRef.current = requestId;
    if (isCircleFocusedRef.current) {
      setIsCheckingRooms(true);
    }
    try {
      const counts = await getPublicCircleRoomCounts();
      if (isCircleFocusedRef.current && publicCountsRequestRef.current === requestId) {
        setPublicCounts({ ...DEFAULT_PUBLIC_COUNTS, ...counts });
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle-public-counts] error', { message: error?.message });
      }
      if (isCircleFocusedRef.current && publicCountsRequestRef.current === requestId) {
        setPublicCounts(DEFAULT_PUBLIC_COUNTS);
      }
    } finally {
      if (isCircleFocusedRef.current && publicCountsRequestRef.current === requestId) {
        setIsCheckingRooms(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      isCircleFocusedRef.current = true;
      void loadPublicCounts();
      const interval = setInterval(() => {
        void loadPublicCounts();
      }, 45000);
      return () => {
        isCircleFocusedRef.current = false;
        publicCountsRequestRef.current += 1;
        clearInterval(interval);
      };
    }, [loadPublicCounts]),
  );

  async function openCreateMode() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const premium = await isPremium(user?.id);
      if (!premium) {
        showHostingGate('circle_create_button');
        return;
      }
      setMode(mode === 'create' ? null : 'create');
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] hosting gate check failed', { message: error?.message });
      }
      showHostingGate('circle_create_check_failed');
    } finally {
      endWork();
    }
  }

  async function openPublicRoom(roomType) {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const room = await joinPublicCircleRoom(roomType);
      router.push({ pathname: '/circle-room', params: { roomId: room.id } });
      void loadPublicCounts();
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] public room open failed', { code: error?.code, message: error?.message });
      }
      setMessage("Couldn't open CIRCLE right now. Try again.");
    } finally {
      endWork();
    }
  }

  async function createPrivateRoom() {
    if (isWorking) return;
    if (!canCreate) {
      setMessage('Name the room first.');
      return;
    }
    if (!beginWork()) return;
    setMessage(null);
    try {
      const premium = await isPremium(user?.id);
      if (!premium) {
        showHostingGate('circle_create_submit');
        return;
      }
      const room = await createCircleRoom({
        title: roomName.trim(),
        durationMinutes,
        roomType: 'private',
        visibility: 'private',
      });
      router.push({ pathname: '/circle-room', params: { roomId: room.id } });
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] private room create failed', { code: error?.code, message: error?.message });
      }
      setMessage("Couldn't create CIRCLE right now. Try again.");
    } finally {
      endWork();
    }
  }

  async function joinPrivateRoom() {
    if (isWorking) return;
    const code = normalizeInviteCode(inviteCode);
    if (!code) {
      setMessage('Room not found.');
      return;
    }
    if (!beginWork()) return;
    setMessage(null);
    trackEvent('circle_join_code_submitted', {
      room_type: 'private',
      visibility: 'private',
    });
    try {
      const room = await joinCircleRoomByCode(code);
      router.push({ pathname: '/circle-room', params: { roomId: room.id } });
    } catch (error) {
      const text = String(error?.message ?? '');
      setMessage(text.includes('not found') ? 'Room not found.' : "Couldn't join right now. Try again.");
    } finally {
      endWork();
    }
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      <View style={styles.headerRow}>
        <Pressable style={styles.iconButton} onPress={goBackSafely}>
          <Feather name="arrow-left" size={18} color={UI.text} />
        </Pressable>
        {isWorking ? <ActivityIndicator color={UI.blue} /> : null}
      </View>

      <Text style={styles.kicker}>CIRCLE</Text>
      <Text style={styles.title}>CIRCLE</Text>
      <Text style={styles.subtitle}>Lock in with people. Leave with proof.</Text>

      <CoachMarkTour
        tourKey="circle"
        steps={[
          {
            targetLabel: 'Public rooms',
            title: 'Lock in with others.',
            body: 'Join quiet public rooms when you want accountability without needing friends online.',
            placement: 'center',
          },
          {
            targetLabel: 'Private CIRCLE',
            title: 'Bring your people.',
            body: 'Create or join private rooms with a code.',
            placement: 'bottom',
          },
          {
            targetLabel: 'Commitment',
            title: "Say what you're locking into.",
            body: 'CIRCLE works because everyone commits before the room starts.',
            placement: 'center',
          },
          {
            targetLabel: 'Receipt',
            title: 'Leave with proof.',
            body: 'At the end, DROME gives you a receipt of showing up.',
            placement: 'center',
          },
        ]}
      />

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Public Rooms</Text>
        <Text style={styles.sectionCopy}>{isCheckingRooms ? 'Checking rooms...' : 'Join a quiet room with people locking in now.'}</Text>
        <View style={styles.cardStack}>
          {PUBLIC_ROOMS.map((room) => (
            <Pressable
              key={room.roomType}
              style={styles.roomCard}
              onPress={() => openPublicRoom(room.roomType)}
              disabled={isWorking}>
              <View style={styles.roomCardTop}>
                <View>
                  <Text style={styles.roomTitle}>{room.title}</Text>
                  <Text style={styles.roomMeta}>{room.duration}</Text>
                </View>
                <Feather name="arrow-right" size={18} color={UI.blue} />
              </View>
              <Text style={styles.roomCopy}>{room.copy}</Text>
              <Text style={styles.roomCount}>{publicCounts[room.roomType]?.label ?? 'Quiet room'}</Text>
              <Text style={styles.roomAction}>Join room</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Private CIRCLE</Text>
        <Text style={styles.sectionCopy}>Create a room for friends or join with a code.</Text>
        <View style={styles.modeRow}>
          <Pressable
            style={[styles.modeButton, mode === 'create' && styles.modeButtonActive]}
            onPress={openCreateMode}>
            <Text style={[styles.modeText, mode === 'create' && styles.modeTextActive]}>Create room</Text>
          </Pressable>
          <Pressable
            style={[styles.modeButton, mode === 'join' && styles.modeButtonActive]}
            onPress={() => {
              setMode(mode === 'join' ? null : 'join');
              setMessage(null);
            }}>
            <Text style={[styles.modeText, mode === 'join' && styles.modeTextActive]}>Join with code</Text>
          </Pressable>
        </View>

        {mode === 'create' ? (
          <View style={styles.formCard}>
            <TextInput
              value={roomName}
              onChangeText={setRoomName}
              placeholder="Room name"
              placeholderTextColor={UI.faint}
              style={styles.input}
            />
            <Text style={styles.formLabel}>Duration</Text>
            <View style={styles.durationRow}>
              {DURATION_OPTIONS.map((option) => (
                <Pressable
                  key={option}
                  style={[styles.durationChip, durationMinutes === option && styles.durationChipActive]}
                  onPress={() => setDurationMinutes(option)}>
                  <Text style={[styles.durationText, durationMinutes === option && styles.durationTextActive]}>
                    {option} min
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={styles.primaryButton} onPress={createPrivateRoom} disabled={isWorking}>
              <Text style={styles.primaryText}>Create CIRCLE</Text>
            </Pressable>
          </View>
        ) : null}

        {mode === 'hosting_gate' ? (
          <View style={styles.formCard}>
            <Text style={styles.gateTitle}>Host private CIRCLE rooms with Premium</Text>
            <Text style={styles.sectionCopy}>
              You can still join public rooms or enter a room code. Upgrade when you are ready to host your own lock-ins.
            </Text>
            <View style={styles.gateActions}>
              <Pressable
                style={styles.primaryButton}
                onPress={() => {
                  trackEvent('premium_upgrade_tapped', {
                    source: 'circle_hosting_gate',
                    feature_gate: 'circle_private_hosting',
                  });
                  router.push({
                    pathname: '/paywall',
                    params: { source: 'circle_hosting_gate', feature_gate: 'circle_private_hosting' },
                  });
                }}
                disabled={isWorking}>
                <Text style={styles.primaryText}>Upgrade</Text>
              </Pressable>
              <Pressable
                style={styles.secondaryButton}
                onPress={() => {
                  setMode('join');
                  setMessage(null);
                }}
                disabled={isWorking}>
                <Text style={styles.secondaryText}>Join with code</Text>
              </Pressable>
              <Pressable
                style={styles.quietButton}
                onPress={() => {
                  setMode(null);
                  setMessage(null);
                }}
                disabled={isWorking}>
                <Text style={styles.quietText}>Not now</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {mode === 'join' ? (
          <View style={styles.formCard}>
            <TextInput
              value={inviteCode}
              onChangeText={(value) => setInviteCode(normalizeInviteCode(value))}
              autoCapitalize="characters"
              placeholder="Enter invite code"
              placeholderTextColor={UI.faint}
              style={styles.input}
            />
            <Text style={styles.helperText}>Ask your friend for their room code.</Text>
            <Pressable style={styles.primaryButton} onPress={joinPrivateRoom} disabled={isWorking}>
              <Text style={styles.primaryText}>Join CIRCLE</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  content: {
    paddingHorizontal: 22,
  },
  headerRow: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: UI.panelSoft,
    borderWidth: 1,
    borderColor: UI.border,
  },
  kicker: {
    color: UI.faint,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
    marginBottom: 14,
  },
  title: {
    color: UI.text,
    fontSize: 34,
    fontWeight: '700',
    marginBottom: 8,
  },
  subtitle: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 24,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    color: UI.text,
    fontSize: 19,
    fontWeight: '700',
    marginBottom: 6,
  },
  sectionCopy: {
    color: UI.muted,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 12,
  },
  cardStack: {
    gap: 10,
  },
  roomCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 15,
  },
  roomCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  roomTitle: {
    color: UI.text,
    fontSize: 17,
    fontWeight: '700',
  },
  roomMeta: {
    color: UI.blue,
    fontSize: 12,
    marginTop: 5,
  },
  roomCopy: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 12,
  },
  roomCount: {
    color: UI.text,
    fontSize: 12,
    fontWeight: '800',
    marginTop: 10,
  },
  roomAction: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '800',
    marginTop: 12,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 10,
  },
  modeButton: {
    flex: 1,
    height: 48,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeButtonActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.11)',
  },
  modeText: {
    color: UI.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  modeTextActive: {
    color: UI.blue,
  },
  formCard: {
    marginTop: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 14,
    gap: 12,
  },
  input: {
    minHeight: 52,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    paddingHorizontal: 14,
    color: UI.text,
    fontSize: 15,
  },
  formLabel: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  gateTitle: {
    color: UI.text,
    fontSize: 16,
    fontWeight: '800',
  },
  gateActions: {
    gap: 10,
  },
  helperText: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: -4,
  },
  durationRow: {
    flexDirection: 'row',
    gap: 8,
  },
  durationChip: {
    flex: 1,
    height: 40,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: UI.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  durationChipActive: {
    borderColor: 'rgba(134, 183, 255, 0.5)',
    backgroundColor: 'rgba(134, 183, 255, 0.14)',
  },
  durationText: {
    color: UI.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  durationTextActive: {
    color: UI.text,
  },
  primaryButton: {
    height: 50,
    borderRadius: 16,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: {
    color: '#08111F',
    fontSize: 14,
    fontWeight: '800',
  },
  secondaryButton: {
    height: 50,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    color: UI.text,
    fontSize: 14,
    fontWeight: '700',
  },
  quietButton: {
    height: 42,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quietText: {
    color: UI.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  message: {
    color: UI.blue,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
});
