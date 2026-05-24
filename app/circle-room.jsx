import { Feather } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import {
  completeCircleRoom,
  getCircleParticipants,
  getCircleReceipt,
  getCircleRoom,
  updateCircleCommitment,
  updateCircleParticipantStatus,
} from '@/utils/circle';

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

const VISIBILITY_OPTIONS = [
  {
    value: 'private',
    label: 'Private',
    copy: 'Only you see the exact commitment.',
  },
  {
    value: 'category',
    label: 'Category',
    copy: 'Others see a broad label.',
  },
  {
    value: 'public',
    label: 'Public',
    copy: 'Others can see the commitment.',
  },
];

const CATEGORY_OPTIONS = ['Studying', 'Building', 'Writing', 'Cleaning', 'Admin', 'Health', 'Other'];
const STATUS_OPTIONS = [
  { value: 'locked_in', label: 'Locked in' },
  { value: 'still_here', label: 'Still here' },
  { value: 'done', label: 'Done' },
  { value: 'resetting', label: 'Resetting' },
];

function statusLabel(status) {
  const match = STATUS_OPTIONS.find((option) => option.value === status);
  if (match) return match.label;
  return status === 'joined' ? 'Joined' : 'Left';
}

function roomStatusLabel(status) {
  if (status === 'waiting') return 'Waiting';
  if (status === 'active') return 'Active';
  if (status === 'complete') return 'Complete';
  if (status === 'cancelled') return 'Cancelled';
  return 'Waiting';
}

function commitmentPreview(participant) {
  if (!participant?.commitment_text) return 'Commitment not set yet';
  if (participant.commitment_visibility === 'public') return participant.commitment_text;
  if (participant.commitment_visibility === 'category') return participant.commitment_category || 'Category set';
  return 'Private commitment';
}

export default function CircleRoomScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { roomId } = useLocalSearchParams();
  const { user } = useAuth();
  const [room, setRoom] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [commitmentText, setCommitmentText] = useState('');
  const [commitmentVisibility, setCommitmentVisibility] = useState('private');
  const [commitmentCategory, setCommitmentCategory] = useState('Studying');
  const [message, setMessage] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isWorking, setIsWorking] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');

  const roomIdValue = Array.isArray(roomId) ? roomId[0] : roomId;
  const currentParticipant = useMemo(
    () => participants.find((participant) => participant.user_id === user?.id) ?? null,
    [participants, user?.id],
  );

  const loadRoom = useCallback(async () => {
    if (!roomIdValue) {
      setMessage('Room not found.');
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setMessage(null);
    try {
      const [nextRoom, nextParticipants] = await Promise.all([
        getCircleRoom(roomIdValue),
        getCircleParticipants(roomIdValue),
      ]);
      if (!nextRoom) {
        setMessage('Room not found.');
      }
      setRoom(nextRoom);
      setParticipants(nextParticipants);
      const participant = nextParticipants.find((item) => item.user_id === user?.id);
      setCommitmentText(participant?.commitment_text ?? '');
      setCommitmentVisibility(participant?.commitment_visibility ?? (nextRoom?.visibility === 'public' ? 'category' : 'private'));
      setCommitmentCategory(participant?.commitment_category ?? 'Studying');
    } catch (error) {
      setMessage(error?.message || "Couldn't load CIRCLE right now.");
    } finally {
      setIsLoading(false);
    }
  }, [roomIdValue, user?.id]);

  useFocusEffect(
    useCallback(() => {
      void loadRoom();
    }, [loadRoom]),
  );

  async function copyInviteCode() {
    if (!room?.invite_code) return;
    await Clipboard.setStringAsync(room.invite_code);
    setCopyStatus('Copied');
    setTimeout(() => setCopyStatus(''), 1600);
  }

  async function saveCommitment() {
    if (isWorking) return;
    if (!commitmentText.trim()) {
      setMessage('Name what you are locking into.');
      return;
    }
    setIsWorking(true);
    setMessage(null);
    try {
      const participant = await updateCircleCommitment({
        roomId: roomIdValue,
        commitmentText: commitmentText.trim(),
        commitmentVisibility,
        commitmentCategory: commitmentVisibility === 'category' ? commitmentCategory : null,
      });
      setParticipants((current) => {
        const withoutSelf = current.filter((item) => item.user_id !== participant.user_id);
        return [...withoutSelf, participant];
      });
      setMessage('Commitment saved.');
    } catch (error) {
      setMessage(error?.message || "Couldn't save commitment right now.");
    } finally {
      setIsWorking(false);
    }
  }

  async function updateStatus(status) {
    if (isWorking) return;
    setIsWorking(true);
    setMessage(null);
    try {
      const participant = await updateCircleParticipantStatus({ roomId: roomIdValue, status });
      setParticipants((current) => {
        const withoutSelf = current.filter((item) => item.user_id !== participant.user_id);
        return [...withoutSelf, participant];
      });
      setMessage(`${statusLabel(status)}.`);
    } catch (error) {
      setMessage(error?.message || "Couldn't update status right now.");
    } finally {
      setIsWorking(false);
    }
  }

  async function showReceipt() {
    if (isWorking) return;
    setIsWorking(true);
    setMessage(null);
    try {
      const nextReceipt = await completeCircleRoom(roomIdValue);
      setReceipt(nextReceipt);
      setRoom(nextReceipt.room);
      setParticipants(nextReceipt.participants);
    } catch (error) {
      try {
        const nextReceipt = await getCircleReceipt(roomIdValue);
        setReceipt(nextReceipt);
      } catch {
        setMessage(error?.message || "Couldn't open receipt right now.");
      }
    } finally {
      setIsWorking(false);
    }
  }

  if (receipt) {
    const participant = receipt.participant;
    return (
      <ScrollView
        style={styles.root}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
        showsVerticalScrollIndicator={false}>
        <Text style={styles.kicker}>CIRCLE Receipt</Text>
        <Text style={styles.title}>CIRCLE complete.</Text>
        <Text style={styles.subtitle}>Leave with proof, then choose what comes next.</Text>

        <View style={styles.receiptGrid}>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Room duration</Text>
            <Text style={styles.cardValue}>{receipt.room?.duration_minutes ?? 0} min</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Your status</Text>
            <Text style={styles.cardValue}>{statusLabel(participant?.status ?? 'joined')}</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Locked minutes</Text>
            <Text style={styles.cardValue}>{participant?.locked_minutes ?? 0}</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Check-in</Text>
            <Text style={styles.cardValue}>{participant?.completed_checkin || 'Made progress'}</Text>
          </View>
        </View>

        <View style={styles.bottomActions}>
          <Pressable style={styles.primaryButton} onPress={() => router.replace('/(app)')}>
            <Text style={styles.primaryText}>Done</Text>
          </Pressable>
          <Pressable style={styles.secondaryButton} onPress={() => router.replace('/flow-state')}>
            <Text style={styles.secondaryText}>Start Solo Flow State</Text>
          </Pressable>
          <Pressable style={styles.secondaryButton} onPress={() => router.replace('/circle')}>
            <Text style={styles.secondaryText}>Start another CIRCLE</Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
      refreshControl={<RefreshControl refreshing={isLoading} onRefresh={loadRoom} tintColor={UI.blue} />}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      <View style={styles.headerRow}>
        <Pressable style={styles.iconButton} onPress={() => router.back()}>
          <Feather name="arrow-left" size={18} color={UI.text} />
        </Pressable>
        {isWorking ? <ActivityIndicator color={UI.blue} /> : null}
      </View>

      <Text style={styles.kicker}>CIRCLE</Text>
      <Text style={styles.title}>{room?.title ?? 'CIRCLE'}</Text>
      <Text style={styles.subtitle}>
        {room ? `${room.duration_minutes} min · ${roomStatusLabel(room.status)}` : 'Quiet room'}
      </Text>

      {room?.invite_code ? (
        <View style={styles.inviteCard}>
          <View>
            <Text style={styles.cardLabel}>Invite code</Text>
            <Text style={styles.inviteCode}>{room.invite_code}</Text>
          </View>
          <Pressable style={styles.copyButton} onPress={copyInviteCode}>
            <Text style={styles.copyButtonText}>{copyStatus || 'Copy code'}</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>What are you locking into?</Text>
        <TextInput
          value={commitmentText}
          onChangeText={setCommitmentText}
          placeholder="Finish Chapter 3"
          placeholderTextColor={UI.faint}
          style={styles.input}
        />

        <View style={styles.visibilityStack}>
          {VISIBILITY_OPTIONS.map((option) => {
            const active = commitmentVisibility === option.value;
            return (
              <Pressable
                key={option.value}
                style={[styles.visibilityCard, active && styles.visibilityCardActive]}
                onPress={() => setCommitmentVisibility(option.value)}>
                <View style={styles.visibilityTop}>
                  <Text style={[styles.visibilityLabel, active && styles.visibilityLabelActive]}>{option.label}</Text>
                  {active ? <Feather name="check" size={14} color={UI.blue} /> : null}
                </View>
                <Text style={styles.visibilityCopy}>{option.copy}</Text>
              </Pressable>
            );
          })}
        </View>

        {commitmentVisibility === 'category' ? (
          <View style={styles.categoryWrap}>
            {CATEGORY_OPTIONS.map((category) => (
              <Pressable
                key={category}
                style={[styles.categoryChip, commitmentCategory === category && styles.categoryChipActive]}
                onPress={() => setCommitmentCategory(category)}>
                <Text style={[styles.categoryText, commitmentCategory === category && styles.categoryTextActive]}>
                  {category}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <Pressable style={styles.primaryButton} onPress={saveCommitment} disabled={isWorking}>
          <Text style={styles.primaryText}>Save commitment</Text>
        </Pressable>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Status</Text>
        <View style={styles.statusGrid}>
          {STATUS_OPTIONS.map((option) => (
            <Pressable
              key={option.value}
              style={[styles.statusButton, currentParticipant?.status === option.value && styles.statusButtonActive]}
              onPress={() => updateStatus(option.value)}
              disabled={isWorking}>
              <Text style={[styles.statusText, currentParticipant?.status === option.value && styles.statusTextActive]}>
                {option.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>People here</Text>
        <Text style={styles.sectionCopy}>Refresh when you want the latest room receipt.</Text>
        <View style={styles.participantStack}>
          {participants.length > 0 ? participants.map((participant) => (
            <View key={participant.id} style={styles.participantCard}>
              <View>
                <Text style={styles.participantName}>
                  {participant.user_id === user?.id ? 'You' : participant.display_name || 'DROME user'}
                </Text>
                <Text style={styles.participantCommitment}>{commitmentPreview(participant)}</Text>
              </View>
              <Text style={styles.participantStatus}>{statusLabel(participant.status)}</Text>
            </View>
          )) : (
            <View style={styles.participantCard}>
              <Text style={styles.participantCommitment}>Participants will appear here.</Text>
            </View>
          )}
        </View>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <View style={styles.bottomActions}>
        <Pressable style={styles.primaryButton} onPress={showReceipt} disabled={isWorking}>
          <Text style={styles.primaryText}>Show receipt</Text>
        </Pressable>
        <Pressable style={styles.secondaryButton} onPress={loadRoom}>
          <Text style={styles.secondaryText}>Refresh</Text>
        </Pressable>
      </View>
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
    fontSize: 32,
    fontWeight: '700',
    marginBottom: 8,
  },
  subtitle: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 22,
  },
  section: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 15,
    marginBottom: 14,
    gap: 12,
  },
  sectionTitle: {
    color: UI.text,
    fontSize: 17,
    fontWeight: '700',
  },
  sectionCopy: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
  },
  inviteCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 15,
    marginBottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  cardLabel: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  inviteCode: {
    color: UI.text,
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: 2,
    marginTop: 6,
  },
  copyButton: {
    minWidth: 92,
    height: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.36)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  copyButtonText: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '700',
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
  visibilityStack: {
    gap: 8,
  },
  visibilityCard: {
    borderRadius: 15,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    padding: 12,
  },
  visibilityCardActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.1)',
  },
  visibilityTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  visibilityLabel: {
    color: UI.text,
    fontSize: 13,
    fontWeight: '700',
  },
  visibilityLabelActive: {
    color: UI.blue,
  },
  visibilityCopy: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 5,
  },
  categoryWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  categoryChip: {
    minHeight: 34,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: UI.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  categoryChipActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.12)',
  },
  categoryText: {
    color: UI.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  categoryTextActive: {
    color: UI.text,
  },
  statusGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statusButton: {
    width: '48%',
    minHeight: 42,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusButtonActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.12)',
  },
  statusText: {
    color: UI.muted,
    fontSize: 12,
    fontWeight: '700',
  },
  statusTextActive: {
    color: UI.blue,
  },
  participantStack: {
    gap: 8,
  },
  participantCard: {
    minHeight: 58,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  participantName: {
    color: UI.text,
    fontSize: 13,
    fontWeight: '700',
  },
  participantCommitment: {
    color: UI.muted,
    fontSize: 12,
    marginTop: 4,
    maxWidth: 220,
  },
  participantStatus: {
    color: UI.blue,
    fontSize: 11,
    fontWeight: '700',
  },
  message: {
    color: UI.blue,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  primaryButton: {
    minHeight: 50,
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
    minHeight: 50,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    color: UI.text,
    fontSize: 14,
    fontWeight: '700',
  },
  bottomActions: {
    gap: 10,
  },
  receiptGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 22,
  },
  receiptCard: {
    width: '48%',
    minHeight: 96,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 14,
    justifyContent: 'space-between',
  },
  cardValue: {
    color: UI.text,
    fontSize: 18,
    fontWeight: '800',
    marginTop: 10,
  },
});
