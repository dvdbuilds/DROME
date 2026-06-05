import { Feather } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { trackEvent } from '@/utils/analytics';
import {
  completeExpiredCircleRoom,
  finishCircleRoom,
  getCircleParticipants,
  getCircleReceipt,
  getCircleRoom,
  leaveCircleRoom,
  saveCircleCheckin,
  startCircleRoom,
  subscribeToCircleRoom,
  updateCircleCommitment,
  updateCircleParticipantStatus,
} from '@/utils/circle';
import { getFriendlyErrorMessage } from '@/utils/errorMessages';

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
const CHECKIN_OPTIONS = ['Completed', 'Made progress', 'Still working'];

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

function commitmentPreview(participant, isSelf = false) {
  if (!participant?.commitment_text) return 'Commitment not set yet';
  if (isSelf) return participant.commitment_text;
  if (participant.commitment_visibility === 'public') return participant.commitment_text;
  if (participant.commitment_visibility === 'category') return participant.commitment_category || 'Category set';
  return 'Locked in';
}

function formatClock(secondsValue) {
  const seconds = Math.max(0, Math.floor(Number(secondsValue ?? 0)));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const mm = String(minutes % 60).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function roomTiming(room, now) {
  const started = new Date(room?.started_at ?? Date.now()).getTime();
  const durationSeconds = Number(room?.duration_minutes ?? 0) * 60;
  if (!Number.isFinite(started) || !durationSeconds) {
    return { elapsedSeconds: 0, remainingSeconds: 0, expired: false };
  }
  const elapsedSeconds = Math.max(0, Math.floor((now - started) / 1000));
  const remainingSeconds = Math.max(0, durationSeconds - elapsedSeconds);
  return {
    elapsedSeconds,
    remainingSeconds,
    expired: elapsedSeconds >= durationSeconds,
  };
}

function normalizeInviteCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatInviteCode(value) {
  const code = normalizeInviteCode(value);
  if (code.length <= 6) return code;
  return code.replace(/(.{3})(?=.)/g, '$1-');
}

function dedupeParticipants(list) {
  const byKey = new Map();
  (Array.isArray(list) ? list : []).forEach((participant) => {
    const key = participant?.user_id || participant?.id;
    if (!key) return;
    byKey.set(key, participant);
  });
  return Array.from(byKey.values());
}

function presenceCountLabel(count) {
  if (count <= 0) return 'Quiet room';
  if (count === 1) return '1 person here';
  return `${count} people here`;
}

function roomTypeLabel(value) {
  if (value === 'study_sprint') return 'Study Sprint';
  if (value === 'deep_work') return 'Deep Work';
  if (value === 'night_grind') return 'Night Grind';
  return 'Private CIRCLE';
}

function formatReceiptDate(value) {
  const timestamp = value ? new Date(value).getTime() : Date.now();
  const date = new Date(Number.isFinite(timestamp) ? timestamp : Date.now());
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function buildReceiptSummary(receipt, room) {
  const sourceRoom = receipt?.room ?? room ?? {};
  const title = receipt?.room_title ?? sourceRoom?.title ?? 'CIRCLE';
  const duration = Number(receipt?.room_duration_minutes ?? sourceRoom?.duration_minutes ?? 0);
  const people = Number(receipt?.participant_count ?? receipt?.people_joined ?? 0);
  const done = Number(receipt?.done_count ?? receipt?.people_done ?? 0);
  const totalMinutes = Number(receipt?.total_locked_minutes ?? 0);
  const checkin = receipt?.current_user_checkin ?? receipt?.participant?.completed_checkin ?? 'Made progress';

  return [
    'CIRCLE complete on DROME',
    '',
    title,
    `${duration} min lock-in`,
    `${people} people showed up`,
    `${done} marked Done`,
    `${totalMinutes} total minutes locked in`,
    '',
    `I checked in: ${checkin}`,
  ].join('\n');
}

function CircleReceiptCard({ receipt, room, participant }) {
  const sourceRoom = receipt?.room ?? room ?? {};
  const title = receipt?.room_title ?? sourceRoom?.title ?? 'CIRCLE';
  const typeLabel = roomTypeLabel(receipt?.room_type ?? sourceRoom?.room_type);
  const duration = Number(receipt?.room_duration_minutes ?? sourceRoom?.duration_minutes ?? 0);
  const people = Number(receipt?.participant_count ?? receipt?.people_joined ?? 0);
  const done = Number(receipt?.done_count ?? receipt?.people_done ?? 0);
  const totalMinutes = Number(receipt?.total_locked_minutes ?? 0);
  const checkin = receipt?.current_user_checkin ?? participant?.completed_checkin ?? 'Made progress';
  const lockedMinutes = Number(receipt?.current_user_locked_minutes ?? participant?.locked_minutes ?? 0);
  const endedAt = sourceRoom?.ended_at ?? sourceRoom?.updated_at ?? new Date().toISOString();

  return (
    <View style={styles.shareReceiptCard}>
      <View style={styles.shareReceiptGlow} pointerEvents="none" />
      <View style={styles.shareReceiptHeader}>
        <View>
          <Text style={styles.shareReceiptKicker}>DROME CIRCLE</Text>
          <Text style={styles.shareReceiptTitle}>CIRCLE complete.</Text>
          <Text style={styles.shareReceiptSubtitle}>Proof of showing up.</Text>
        </View>
        <View style={styles.shareReceiptMark}>
          <Feather name="check" size={18} color="#08111F" />
        </View>
      </View>

      <View style={styles.shareReceiptRoom}>
        <Text style={styles.shareReceiptRoomTitle}>{title}</Text>
        <Text style={styles.shareReceiptMeta}>{typeLabel} - {formatReceiptDate(endedAt)}</Text>
      </View>

      <View style={styles.shareReceiptStats}>
        <View style={styles.shareReceiptStat}>
          <Text style={styles.shareReceiptStatValue}>{duration}</Text>
          <Text style={styles.shareReceiptStatLabel}>min lock-in</Text>
        </View>
        <View style={styles.shareReceiptStat}>
          <Text style={styles.shareReceiptStatValue}>{people}</Text>
          <Text style={styles.shareReceiptStatLabel}>showed up</Text>
        </View>
        <View style={styles.shareReceiptStat}>
          <Text style={styles.shareReceiptStatValue}>{done}</Text>
          <Text style={styles.shareReceiptStatLabel}>marked Done</Text>
        </View>
      </View>

      <View style={styles.totalLockedRow}>
        <Text style={styles.totalLockedValue}>{totalMinutes}</Text>
        <Text style={styles.totalLockedLabel}>total minutes locked in</Text>
      </View>

      <View style={styles.shareReceiptYou}>
        <Text style={styles.shareReceiptYouLabel}>You</Text>
        <Text style={styles.shareReceiptYouText}>{checkin} - {lockedMinutes} min</Text>
      </View>

      <Text style={styles.poweredBy}>Powered by DROME</Text>
    </View>
  );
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
  const [isEditingCommitment, setIsEditingCommitment] = useState(true);
  const [selectedCheckin, setSelectedCheckin] = useState('Made progress');
  const [message, setMessage] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isWorking, setIsWorking] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [receiptShareStatus, setReceiptShareStatus] = useState('');
  const [now, setNow] = useState(Date.now());
  const editingCommitmentRef = useRef(false);
  const realtimeRefreshRef = useRef(null);
  const roomMetaRef = useRef({ room_type: 'unknown', visibility: 'unknown' });
  const isWorkingRef = useRef(false);

  const roomIdValue = Array.isArray(roomId) ? roomId[0] : roomId;
  const currentParticipant = useMemo(
    () => participants.find((participant) => participant.user_id === user?.id) ?? null,
    [participants, user?.id],
  );
  const activeParticipants = useMemo(
    () => participants.filter((participant) => participant.status !== 'left'),
    [participants],
  );
  const leftParticipants = useMemo(
    () => participants.filter((participant) => participant.status === 'left'),
    [participants],
  );
  const isHost = Boolean(room?.host_user_id && room.host_user_id === user?.id);
  const timing = roomTiming(room, now);
  const needsCheckin = room?.status === 'complete' && !currentParticipant?.completed_checkin;
  const hasCheckin = Boolean(currentParticipant?.completed_checkin);
  const activeCountText = presenceCountLabel(activeParticipants.length);
  const waitingCopy = !isHost
    ? 'Waiting for host to start.'
    : activeParticipants.length <= 1
      ? 'Share your code to bring someone in.'
      : 'Everyone can add a commitment before the room starts.';

  function goBackSafely() {
    if (typeof router.canGoBack === 'function' && router.canGoBack()) {
      router.back();
    } else {
      router.replace('/circle');
    }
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
    if (room?.status !== 'active') return undefined;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [room?.status]);

  useEffect(() => {
    editingCommitmentRef.current = isEditingCommitment;
  }, [isEditingCommitment]);

  useEffect(() => {
    roomMetaRef.current = {
      room_type: room?.room_type ?? 'unknown',
      visibility: room?.visibility ?? 'unknown',
    };
  }, [room?.room_type, room?.visibility]);

  const loadRoom = useCallback(async (options = {}) => {
    if (!roomIdValue) {
      setMessage('Room not found.');
      setIsLoading(false);
      return;
    }

    if (!options.silent) {
      setIsLoading(true);
    }
    setMessage(null);
    try {
      const [nextRoom, nextParticipants] = await Promise.all([
        getCircleRoom(roomIdValue),
        getCircleParticipants(roomIdValue),
      ]);
      if (!nextRoom) {
        setMessage('Room not found.');
      }
      const cleanParticipants = dedupeParticipants(nextParticipants);
      setRoom(nextRoom);
      setParticipants(cleanParticipants);
      setNow(Date.now());
      const participant = cleanParticipants.find((item) => item.user_id === user?.id);
      const preserveDraft = options.preserveDraft === true && editingCommitmentRef.current;
      if (!preserveDraft) {
        setCommitmentText(participant?.commitment_text ?? '');
        setCommitmentVisibility(participant?.commitment_visibility ?? (nextRoom?.visibility === 'public' ? 'category' : 'private'));
        setCommitmentCategory(participant?.commitment_category ?? 'Studying');
      }
      setSelectedCheckin(participant?.completed_checkin ?? 'Made progress');
      if (!preserveDraft) {
        setIsEditingCommitment(!participant?.commitment_text);
      }
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't load CIRCLE right now."));
    } finally {
      if (!options.silent) {
        setIsLoading(false);
      }
    }
  }, [roomIdValue, user?.id]);

  const refreshFromRealtime = useCallback(() => {
    if (realtimeRefreshRef.current) {
      clearTimeout(realtimeRefreshRef.current);
    }
    realtimeRefreshRef.current = setTimeout(() => {
      realtimeRefreshRef.current = null;
      void loadRoom({ preserveDraft: true, silent: true });
    }, 260);
  }, [loadRoom]);

  useFocusEffect(
    useCallback(() => {
      void loadRoom();
    }, [loadRoom]),
  );

  useEffect(() => {
    if (!roomIdValue) return undefined;
    const unsubscribe = subscribeToCircleRoom(roomIdValue, {
      onConnected: () => {
        trackEvent('circle_realtime_connected', {
          room_type: roomMetaRef.current.room_type,
          visibility: roomMetaRef.current.visibility,
        });
      },
      onRoomChange: refreshFromRealtime,
      onParticipantsChange: refreshFromRealtime,
      onError: (error) => {
        if (__DEV__) {
          console.warn('[circle] realtime skipped', error?.message ?? error);
        }
      },
    });
    return () => {
      if (realtimeRefreshRef.current) {
        clearTimeout(realtimeRefreshRef.current);
        realtimeRefreshRef.current = null;
      }
      unsubscribe();
    };
  }, [refreshFromRealtime, roomIdValue]);

  async function copyInviteCode() {
    if (!room?.invite_code) return;
    const code = normalizeInviteCode(room.invite_code);
    try {
      await Clipboard.setStringAsync(code);
      setCopyStatus('Code copied.');
      trackEvent('circle_invite_code_copied', {
        room_type: room?.room_type ?? 'unknown',
        visibility: room?.visibility ?? 'unknown',
      });
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] invite code copy skipped', error?.message ?? error);
      }
      setCopyStatus('Copy this code manually.');
    }
    setTimeout(() => setCopyStatus(''), 1800);
  }

  async function shareInvite() {
    if (!room?.invite_code) return;
    const code = normalizeInviteCode(room.invite_code);
    try {
      const result = await Share.share({
        message: `Join my DROME CIRCLE room: ${room?.title ?? 'CIRCLE'}\n\nCode: ${code}\n\nOpen DROME -> CIRCLE -> Join with code.`,
      });
      if (result?.action !== Share.dismissedAction) {
        trackEvent('circle_invite_shared', {
          room_type: room?.room_type ?? 'unknown',
          visibility: room?.visibility ?? 'unknown',
        });
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] invite share skipped', error?.message ?? error);
      }
    }
  }

  function replaceParticipant(participant) {
    setParticipants((current) => {
      const withoutSelf = current.filter((item) => item.user_id !== participant.user_id);
      return [...withoutSelf, participant];
    });
  }

  async function saveCommitment() {
    if (isWorking) return;
    if (!commitmentText.trim()) {
      setMessage('Name what you are locking into.');
      return;
    }
    if (!beginWork()) return;
    setMessage(null);
    try {
      const participant = await updateCircleCommitment({
        roomId: roomIdValue,
        commitmentText: commitmentText.trim(),
        commitmentVisibility,
        commitmentCategory: commitmentVisibility === 'category' ? commitmentCategory : null,
      });
      replaceParticipant(participant);
      setIsEditingCommitment(false);
      setMessage('Commitment saved.');
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't save commitment right now."));
    } finally {
      endWork();
    }
  }

  async function startRoom() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const nextRoom = await startCircleRoom(roomIdValue);
      setRoom(nextRoom);
      await loadRoom();
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't start CIRCLE right now."));
    } finally {
      endWork();
    }
  }

  async function finishRoom() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const nextRoom = await finishCircleRoom(roomIdValue);
      setRoom(nextRoom);
      await loadRoom();
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't finish CIRCLE right now."));
    } finally {
      endWork();
    }
  }

  async function completeExpiredRoom() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const nextRoom = await completeExpiredCircleRoom(roomIdValue);
      setRoom(nextRoom);
      await loadRoom();
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't complete CIRCLE right now."));
    } finally {
      endWork();
    }
  }

  async function updateStatus(status) {
    if (isWorking || room?.status !== 'active' || !beginWork()) return;
    setMessage(null);
    try {
      const participant = await updateCircleParticipantStatus({ roomId: roomIdValue, status });
      replaceParticipant(participant);
      trackEvent('circle_presence_status_updated', {
        status,
        room_type: room?.room_type ?? 'unknown',
        visibility: room?.visibility ?? 'unknown',
      });
      setMessage(`${statusLabel(status)}.`);
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't update status right now."));
    } finally {
      endWork();
    }
  }

  async function performLeaveCircle() {
    if (isWorking || !roomIdValue || !beginWork()) return;
    setMessage(null);
    try {
      await leaveCircleRoom(roomIdValue);
      router.replace('/circle');
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't leave CIRCLE right now."));
    } finally {
      endWork();
    }
  }

  function leaveCircle() {
    if (isWorking || !room || !['waiting', 'active'].includes(room.status)) return;
    if (isHost && room.status === 'active') {
      Alert.alert(
        'Leave CIRCLE?',
        'The room will keep running. You can come back while it is active.',
        [
          { text: 'Stay', style: 'cancel' },
          { text: 'Leave', style: 'default', onPress: () => { void performLeaveCircle(); } },
        ],
      );
      return;
    }
    void performLeaveCircle();
  }

  async function saveCheckin() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      if (room?.status === 'active' && timing.expired) {
        await completeExpiredCircleRoom(roomIdValue);
      }
      const participant = await saveCircleCheckin({ roomId: roomIdValue, checkin: selectedCheckin });
      replaceParticipant(participant);
      const nextReceipt = await getCircleReceipt(roomIdValue);
      setReceipt(nextReceipt);
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't save check-in right now."));
    } finally {
      endWork();
    }
  }

  async function showReceipt() {
    if (isWorking || !beginWork()) return;
    setMessage(null);
    try {
      const nextReceipt = await getCircleReceipt(roomIdValue);
      setReceipt(nextReceipt);
    } catch (error) {
      setMessage(getFriendlyErrorMessage(error, "Couldn't open receipt right now."));
    } finally {
      endWork();
    }
  }

  async function shareReceipt() {
    if (isWorking || !beginWork()) return;
    const receiptToShare = receipt ?? {
      room,
      participant: currentParticipant,
      people_joined: participants.length,
      people_done: participants.filter((item) => item.status === 'done' || item.completed_checkin === 'Completed').length,
      total_locked_minutes: participants.reduce((sum, item) => sum + Number(item?.locked_minutes ?? 0), 0),
      current_user_checkin: currentParticipant?.completed_checkin ?? 'Made progress',
      current_user_locked_minutes: Number(currentParticipant?.locked_minutes ?? 0),
      room_duration_minutes: Number(room?.duration_minutes ?? 0),
      room_title: room?.title ?? 'CIRCLE',
      room_type: room?.room_type ?? 'private',
      visibility: room?.visibility ?? 'private',
    };
    setReceiptShareStatus('');
    try {
      const result = await Share.share({ message: buildReceiptSummary(receiptToShare, room) });
      if (result?.action !== Share.dismissedAction) {
        trackEvent('circle_receipt_shared', {
          room_type: receiptToShare?.room_type ?? room?.room_type ?? 'unknown',
          visibility: receiptToShare?.visibility ?? room?.visibility ?? 'unknown',
          share_type: 'text',
        });
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] receipt share skipped', error?.message ?? error);
      }
      setReceiptShareStatus('Could not open share sheet.');
    } finally {
      endWork();
    }
  }

  async function copyReceiptSummary() {
    if (isWorking || !beginWork()) return;
    const receiptToCopy = receipt ?? {
      room,
      participant: currentParticipant,
      people_joined: participants.length,
      people_done: participants.filter((item) => item.status === 'done' || item.completed_checkin === 'Completed').length,
      total_locked_minutes: participants.reduce((sum, item) => sum + Number(item?.locked_minutes ?? 0), 0),
      current_user_checkin: currentParticipant?.completed_checkin ?? 'Made progress',
      current_user_locked_minutes: Number(currentParticipant?.locked_minutes ?? 0),
      room_duration_minutes: Number(room?.duration_minutes ?? 0),
      room_title: room?.title ?? 'CIRCLE',
      room_type: room?.room_type ?? 'private',
      visibility: room?.visibility ?? 'private',
    };
    try {
      await Clipboard.setStringAsync(buildReceiptSummary(receiptToCopy, room));
      setReceiptShareStatus('Summary copied.');
      trackEvent('circle_receipt_shared', {
        room_type: receiptToCopy?.room_type ?? room?.room_type ?? 'unknown',
        visibility: receiptToCopy?.visibility ?? room?.visibility ?? 'unknown',
        share_type: 'copy',
      });
    } catch (error) {
      if (__DEV__) {
        console.warn('[circle] receipt copy skipped', error?.message ?? error);
      }
      setReceiptShareStatus('Copy unavailable right now.');
    } finally {
      endWork();
    }
  }

  function renderReceipt() {
    const participant = receipt?.participant ?? currentParticipant;
    const peopleJoined = receipt?.participant_count ?? receipt?.people_joined ?? participants.length;
    const peopleDone =
      receipt?.done_count ??
      receipt?.people_done ??
      participants.filter((item) => item.status === 'done' || item.completed_checkin === 'Completed').length;
    const checkin = participant?.completed_checkin || 'Made progress';
    const lockedMinutes = Number(participant?.locked_minutes ?? 0);
    const totalLockedMinutes = Number(receipt?.total_locked_minutes ?? participants.reduce((sum, item) => sum + Number(item?.locked_minutes ?? 0), 0));

    return (
      <ScrollView
        style={styles.root}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
        showsVerticalScrollIndicator={false}>
        <Text style={styles.kicker}>CIRCLE Receipt</Text>
        <CircleReceiptCard receipt={receipt} room={room} participant={participant} />

        <View style={styles.receiptGrid}>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Room duration</Text>
            <Text style={styles.cardValue}>{receipt?.room?.duration_minutes ?? room?.duration_minutes ?? 0} min</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>People showed up</Text>
            <Text style={styles.cardValue}>{peopleJoined}</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Marked Done</Text>
            <Text style={styles.cardValue}>{peopleDone}</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Total locked in</Text>
            <Text style={styles.cardValue}>{totalLockedMinutes} min</Text>
          </View>
          <View style={styles.receiptCard}>
            <Text style={styles.cardLabel}>Your check-in</Text>
            <Text style={styles.cardValue}>{checkin}</Text>
          </View>
        </View>

        <View style={styles.summaryPanel}>
          <Text style={styles.sectionTitle}>
            {peopleJoined} people showed up - {peopleDone} marked Done
          </Text>
          <Text style={styles.sectionCopy}>You made progress for {lockedMinutes} min.</Text>
          <Text style={styles.sectionCopy}>The share card keeps commitments, invite codes, and names private.</Text>
        </View>

        <View style={styles.bottomActions}>
          <Pressable style={styles.primaryButton} onPress={shareReceipt} disabled={isWorking}>
            <Text style={styles.primaryText}>Share receipt</Text>
          </Pressable>
          <Pressable style={styles.secondaryButton} onPress={copyReceiptSummary} disabled={isWorking}>
            <Text style={styles.secondaryText}>Copy summary</Text>
          </Pressable>
          {receiptShareStatus ? <Text style={styles.message}>{receiptShareStatus}</Text> : null}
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

  if (receipt) {
    return renderReceipt();
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
      refreshControl={<RefreshControl refreshing={isLoading} onRefresh={loadRoom} tintColor={UI.blue} />}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      <View style={styles.headerRow}>
        <Pressable style={styles.iconButton} onPress={goBackSafely}>
          <Feather name="arrow-left" size={18} color={UI.text} />
        </Pressable>
        {isWorking ? <ActivityIndicator color={UI.blue} /> : null}
      </View>

      <Text style={styles.kicker}>CIRCLE</Text>
      <Text style={styles.title}>{room?.title ?? 'CIRCLE'}</Text>
      <Text style={styles.subtitle}>
        {room ? `${room.duration_minutes} min - ${roomStatusLabel(room.status)}` : 'Quiet room'}
      </Text>
      <Text style={styles.presenceLine}>{activeCountText}</Text>

      {room?.visibility === 'private' && room?.invite_code ? (
        <View style={styles.inviteCard}>
          <View style={styles.inviteTop}>
            <View>
              <Text style={styles.inviteTitle}>Invite people</Text>
              <Text style={styles.inviteCopy}>Send this code to someone you want to lock in with.</Text>
            </View>
            <Feather name="send" size={18} color={UI.blue} />
          </View>
          <View style={styles.inviteCodePanel}>
            <Text style={styles.cardLabel}>Invite code</Text>
            <Text style={styles.inviteCode}>{formatInviteCode(room.invite_code)}</Text>
          </View>
          <View style={styles.inviteActions}>
            <Pressable style={styles.copyButton} onPress={copyInviteCode}>
              <Text style={styles.copyButtonText}>{copyStatus || 'Copy code'}</Text>
            </Pressable>
            <Pressable style={styles.shareButton} onPress={shareInvite}>
              <Feather name="share-2" size={14} color={UI.text} />
              <Text style={styles.shareButtonText}>Share invite</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {room?.status === 'waiting' ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Waiting room</Text>
          <Text style={styles.sectionCopy}>{waitingCopy}</Text>
          {isHost ? (
            <Pressable style={styles.primaryButton} onPress={startRoom} disabled={isWorking}>
              <Text style={styles.primaryText}>Start CIRCLE</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {room?.status === 'active' ? (
        <View style={styles.timerPanel}>
          <Text style={styles.cardLabel}>Active lock-in</Text>
          <Text style={styles.timerValue}>{formatClock(timing.remainingSeconds)}</Text>
          <Text style={styles.sectionCopy}>Elapsed {formatClock(timing.elapsedSeconds)} - Remaining {formatClock(timing.remainingSeconds)}</Text>
          <Text style={styles.sectionCopy}>Stay with your commitment. Update your status when needed.</Text>
          {!timing.expired ? (
            <Pressable
              style={[styles.pulseButton, currentParticipant?.status === 'still_here' && styles.pulseButtonActive]}
              onPress={() => updateStatus('still_here')}
              disabled={isWorking}>
              <Feather name="activity" size={14} color={UI.blue} />
              <Text style={styles.pulseButtonText}>Still here</Text>
            </Pressable>
          ) : null}
          {timing.expired ? (
            isHost ? (
              <Pressable style={styles.primaryButton} onPress={finishRoom} disabled={isWorking}>
                <Text style={styles.primaryText}>Finish CIRCLE</Text>
              </Pressable>
            ) : (
              <>
                <Text style={styles.message}>Time is up.</Text>
                <Pressable style={styles.primaryButton} onPress={completeExpiredRoom} disabled={isWorking}>
                  <Text style={styles.primaryText}>Complete check-in</Text>
                </Pressable>
              </>
            )
          ) : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Your commitment</Text>
          {currentParticipant?.commitment_text && !isEditingCommitment ? (
            <Pressable onPress={() => setIsEditingCommitment(true)}>
              <Text style={styles.linkText}>Edit commitment</Text>
            </Pressable>
          ) : null}
        </View>

        {!isEditingCommitment && currentParticipant?.commitment_text ? (
          <View style={styles.commitmentCard}>
            <Text style={styles.commitmentText}>{currentParticipant.commitment_text}</Text>
            <Text style={styles.sectionCopy}>
              {VISIBILITY_OPTIONS.find((option) => option.value === currentParticipant.commitment_visibility)?.label ?? 'Private'}
              {currentParticipant.commitment_category ? ` - ${currentParticipant.commitment_category}` : ''}
            </Text>
          </View>
        ) : (
          <>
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
              <Text style={styles.primaryText}>{currentParticipant?.commitment_text ? 'Save commitment' : 'Add commitment'}</Text>
            </Pressable>
          </>
        )}
      </View>

      {room?.status === 'active' ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Update your status</Text>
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
      ) : null}

      {room?.status === 'complete' ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>How did your lock-in go?</Text>
          {needsCheckin ? (
            <>
              <View style={styles.statusGrid}>
                {CHECKIN_OPTIONS.map((option) => (
                  <Pressable
                    key={option}
                    style={[styles.statusButton, selectedCheckin === option && styles.statusButtonActive]}
                    onPress={() => setSelectedCheckin(option)}
                    disabled={isWorking}>
                    <Text style={[styles.statusText, selectedCheckin === option && styles.statusTextActive]}>
                      {option}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Pressable style={styles.primaryButton} onPress={saveCheckin} disabled={isWorking}>
                <Text style={styles.primaryText}>Save check-in</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={styles.sectionCopy}>Your check-in: {currentParticipant?.completed_checkin ?? 'Made progress'}</Text>
              <Pressable style={styles.primaryButton} onPress={showReceipt} disabled={isWorking}>
                <Text style={styles.primaryText}>View receipt</Text>
              </Pressable>
            </>
          )}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>People here</Text>
        <Text style={styles.sectionCopy}>{activeCountText}. Updates appear as people check in.</Text>
        <View style={styles.participantStack}>
          {activeParticipants.length > 0 ? activeParticipants.map((participant) => {
            const isSelf = participant.user_id === user?.id;
            return (
              <View key={participant.id} style={styles.participantCard}>
                <View style={styles.participantText}>
                  <Text style={styles.participantName}>
                    {isSelf ? 'You' : participant.display_name || 'Someone'}
                  </Text>
                  <Text style={styles.participantCommitment}>{commitmentPreview(participant, isSelf)}</Text>
                </View>
                <Text style={styles.participantStatus}>{statusLabel(participant.status)}</Text>
              </View>
            );
          }) : (
            <View style={styles.participantCard}>
              <Text style={styles.participantCommitment}>Participants will appear here.</Text>
            </View>
          )}
          {leftParticipants.length > 0 ? (
            <>
              <Text style={styles.leftGroupLabel}>Left the room</Text>
              {leftParticipants.map((participant) => {
                const isSelf = participant.user_id === user?.id;
                return (
                  <View key={participant.id} style={[styles.participantCard, styles.participantCardLeft]}>
                    <View style={styles.participantText}>
                      <Text style={styles.participantName}>
                        {isSelf ? 'You' : participant.display_name || 'Someone'}
                      </Text>
                      <Text style={styles.participantCommitment}>Left the room</Text>
                    </View>
                    <Text style={styles.participantStatus}>{statusLabel(participant.status)}</Text>
                  </View>
                );
              })}
            </>
          ) : null}
        </View>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <View style={styles.bottomActions}>
        {room?.status === 'active' && isHost ? (
          <Pressable style={styles.primaryButton} onPress={finishRoom} disabled={isWorking}>
            <Text style={styles.primaryText}>Finish CIRCLE</Text>
          </Pressable>
        ) : null}
        {room?.status === 'complete' && hasCheckin ? (
          <Pressable style={styles.primaryButton} onPress={showReceipt} disabled={isWorking}>
            <Text style={styles.primaryText}>Show receipt</Text>
          </Pressable>
        ) : null}
        <Pressable style={styles.secondaryButton} onPress={loadRoom}>
          <Text style={styles.secondaryText}>Refresh room</Text>
        </Pressable>
        {room?.status === 'waiting' || room?.status === 'active' ? (
          <Pressable style={styles.leaveButton} onPress={leaveCircle} disabled={isWorking}>
            <Text style={styles.leaveButtonText}>Leave CIRCLE</Text>
          </Pressable>
        ) : null}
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
  presenceLine: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '800',
    marginTop: -12,
    marginBottom: 18,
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
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
  linkText: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '700',
  },
  inviteCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 15,
    marginBottom: 14,
    gap: 14,
  },
  inviteTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  inviteTitle: {
    color: UI.text,
    fontSize: 17,
    fontWeight: '800',
  },
  inviteCopy: {
    color: UI.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 5,
  },
  inviteCodePanel: {
    borderRadius: 15,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.22)',
    backgroundColor: 'rgba(134, 183, 255, 0.08)',
    padding: 13,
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
  inviteActions: {
    flexDirection: 'row',
    gap: 10,
  },
  copyButton: {
    flex: 1,
    minHeight: 42,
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
  shareButton: {
    flex: 1,
    minHeight: 42,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 7,
    paddingHorizontal: 12,
  },
  shareButtonText: {
    color: UI.text,
    fontSize: 12,
    fontWeight: '700',
  },
  timerPanel: {
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.24)',
    backgroundColor: 'rgba(134, 183, 255, 0.08)',
    padding: 17,
    marginBottom: 14,
    gap: 10,
  },
  timerValue: {
    color: UI.text,
    fontSize: 52,
    fontWeight: '300',
    letterSpacing: 1,
  },
  pulseButton: {
    alignSelf: 'flex-start',
    minHeight: 38,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.32)',
    backgroundColor: 'rgba(134, 183, 255, 0.08)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 13,
  },
  pulseButtonActive: {
    borderColor: 'rgba(134, 183, 255, 0.54)',
    backgroundColor: 'rgba(134, 183, 255, 0.15)',
  },
  pulseButtonText: {
    color: UI.blue,
    fontSize: 12,
    fontWeight: '800',
  },
  commitmentCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panelSoft,
    padding: 13,
  },
  commitmentText: {
    color: UI.text,
    fontSize: 15,
    lineHeight: 21,
    marginBottom: 8,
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
    paddingHorizontal: 8,
  },
  statusButtonActive: {
    borderColor: 'rgba(134, 183, 255, 0.48)',
    backgroundColor: 'rgba(134, 183, 255, 0.12)',
  },
  statusText: {
    color: UI.muted,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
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
  participantCardLeft: {
    opacity: 0.62,
  },
  leftGroupLabel: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginTop: 8,
  },
  participantText: {
    flex: 1,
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
  leaveButton: {
    minHeight: 48,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(244, 247, 255, 0.16)',
    backgroundColor: 'rgba(255, 255, 255, 0.025)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  leaveButtonText: {
    color: UI.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  bottomActions: {
    gap: 10,
  },
  receiptGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  shareReceiptCard: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.26)',
    backgroundColor: 'rgba(11, 16, 25, 0.98)',
    padding: 20,
    marginBottom: 18,
    gap: 18,
  },
  shareReceiptGlow: {
    position: 'absolute',
    top: -76,
    right: -76,
    width: 170,
    height: 170,
    borderRadius: 85,
    backgroundColor: 'rgba(134, 183, 255, 0.14)',
  },
  shareReceiptHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 14,
  },
  shareReceiptKicker: {
    color: UI.faint,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: 1.6,
    marginBottom: 9,
  },
  shareReceiptTitle: {
    color: UI.text,
    fontSize: 28,
    fontWeight: '800',
  },
  shareReceiptSubtitle: {
    color: UI.muted,
    fontSize: 13,
    marginTop: 6,
  },
  shareReceiptMark: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shareReceiptRoom: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: 'rgba(255, 255, 255, 0.045)',
    padding: 14,
  },
  shareReceiptRoomTitle: {
    color: UI.text,
    fontSize: 18,
    fontWeight: '800',
  },
  shareReceiptMeta: {
    color: UI.muted,
    fontSize: 12,
    marginTop: 6,
  },
  shareReceiptStats: {
    flexDirection: 'row',
    gap: 9,
  },
  shareReceiptStat: {
    flex: 1,
    minHeight: 86,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    padding: 12,
    justifyContent: 'space-between',
  },
  shareReceiptStatValue: {
    color: UI.text,
    fontSize: 24,
    fontWeight: '800',
  },
  shareReceiptStatLabel: {
    color: UI.muted,
    fontSize: 11,
    lineHeight: 15,
  },
  totalLockedRow: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(134, 183, 255, 0.28)',
    backgroundColor: 'rgba(134, 183, 255, 0.1)',
    padding: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 12,
  },
  totalLockedValue: {
    color: UI.text,
    fontSize: 34,
    fontWeight: '800',
  },
  totalLockedLabel: {
    flex: 1,
    color: UI.blue,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'right',
    marginBottom: 5,
  },
  shareReceiptYou: {
    borderTopWidth: 1,
    borderTopColor: UI.border,
    paddingTop: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  shareReceiptYouLabel: {
    color: UI.faint,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  shareReceiptYouText: {
    color: UI.text,
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'right',
  },
  poweredBy: {
    color: UI.faint,
    fontSize: 11,
    textAlign: 'center',
    marginTop: 2,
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
  summaryPanel: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    padding: 15,
    marginBottom: 20,
    gap: 8,
  },
});
