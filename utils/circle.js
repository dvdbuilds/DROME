import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { getDisplayNameFallback, getOrCreateUserProfile, isValidDisplayName } from './profile';
import { supabase } from './supabase';

const ROOM_PRESETS = {
  study_sprint: {
    title: 'Study Sprint',
    durationMinutes: 25,
    timerMode: 'pomodoro',
    roomType: 'study_sprint',
    visibility: 'public',
  },
  deep_work: {
    title: 'Deep Work',
    durationMinutes: 45,
    timerMode: 'open_ended',
    roomType: 'deep_work',
    visibility: 'public',
  },
  night_grind: {
    title: 'Night Grind',
    durationMinutes: 60,
    timerMode: 'open_ended',
    roomType: 'night_grind',
    visibility: 'public',
  },
};

const ROOM_COLUMNS = 'id, host_user_id, room_type, visibility, title, invite_code, duration_minutes, timer_mode, status, started_at, ended_at, created_at, updated_at';
const PARTICIPANT_COLUMNS = 'id, room_id, user_id, display_name, commitment_text, commitment_visibility, commitment_category, status, joined_at, left_at, completed_checkin, locked_minutes, created_at, updated_at';

function createUuid() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  const bytes =
    typeof Crypto.getRandomBytes === 'function'
      ? Crypto.getRandomBytes(16)
      : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return false;
  }
}

async function getCurrentUser() {
  const { data: sessionData } = await supabase.auth.getSession();
  if (sessionData?.session?.user?.id) {
    return sessionData.session.user;
  }

  const { data, error } = await supabase.auth.getUser();
  if (__DEV__) {
    console.log('[circle] create room auth', { hasUser: Boolean(data?.user?.id) });
  }
  if (error || !data?.user?.id) {
    throw new Error('You need to be signed in to create a CIRCLE.');
  }
  return data.user;
}

function normalizeInviteCode(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeVisibility(value, fallback = 'private') {
  return ['private', 'public'].includes(String(value)) ? String(value) : fallback;
}

function normalizeRoomType(value, fallback = 'private') {
  return ['private', 'study_sprint', 'deep_work', 'night_grind'].includes(String(value)) ? String(value) : fallback;
}

function normalizeDuration(value, fallback = 45) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
}

function normalizeCommitmentVisibility(value, fallback = 'private') {
  return ['private', 'category', 'public'].includes(String(value)) ? String(value) : fallback;
}

function normalizeParticipantStatus(value) {
  return ['joined', 'locked_in', 'still_here', 'done', 'resetting', 'left'].includes(String(value))
    ? String(value)
    : 'joined';
}

function normalizeCheckin(value) {
  return ['Completed', 'Made progress', 'Still working'].includes(String(value)) ? String(value) : 'Made progress';
}

function isDoneParticipant(participant) {
  return participant?.status === 'done' || String(participant?.completed_checkin ?? '').toLowerCase() === 'completed';
}

function displayNameFromUser(user) {
  return (
    getDisplayNameFallback(user) ||
    'Someone'
  );
}

async function getCircleDisplayName(user) {
  try {
    const profile = await getOrCreateUserProfile();
    return isValidDisplayName(profile?.display_name) ? profile.display_name.trim() : 'Someone';
  } catch {
    return displayNameFromUser(user);
  }
}

async function ensureOnline() {
  if (!(await isOnline())) {
    throw new Error('CIRCLE needs a connection right now.');
  }
}

async function addParticipant({ roomId, user, status = 'joined', displayName = null }) {
  const payload = {
    room_id: roomId,
    user_id: user.id,
    display_name: displayName || (await getCircleDisplayName(user)),
    status,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await supabase
    .from('circle_participants')
    .upsert(payload, { onConflict: 'room_id,user_id' })
    .select(PARTICIPANT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }
  return data;
}

export function generateInviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

export function getPublicCirclePreset(roomType) {
  return ROOM_PRESETS[roomType] ?? null;
}

export async function createCircleRoom({
  title,
  durationMinutes = 45,
  timerMode = 'open_ended',
  roomType = 'private',
  visibility = 'private',
} = {}) {
  await ensureOnline();
  const user = await getCurrentUser();
  const displayName = await getCircleDisplayName(user);
  if (__DEV__) {
    console.log('[circle] create room auth', { hasUser: Boolean(user?.id) });
  }
  const privateRoom = normalizeVisibility(visibility) === 'private';
  const payload = {
    id: createUuid(),
    host_user_id: user.id,
    room_type: normalizeRoomType(roomType),
    visibility: normalizeVisibility(visibility),
    title: String(title ?? '').trim() || 'Private CIRCLE',
    invite_code: privateRoom ? generateInviteCode() : null,
    duration_minutes: normalizeDuration(durationMinutes),
    timer_mode: timerMode || 'open_ended',
    status: 'waiting',
    updated_at: new Date().toISOString(),
  };
  if (__DEV__) {
    console.log('[circle] create room payload', {
      hasHostUserId: Boolean(payload.host_user_id),
      roomType: payload.room_type,
      visibility: payload.visibility,
    });
  }

  const { error } = await supabase.from('circle_rooms').insert(payload);
  if (error) {
    if (__DEV__) {
      console.warn('[circle] room create error', { code: error.code, message: error.message });
    }
    throw error;
  }

  await addParticipant({ roomId: payload.id, user, displayName });
  trackEvent('circle_room_created', {
    room_type: payload.room_type,
    visibility: payload.visibility,
    duration_minutes: payload.duration_minutes,
  });
  return payload;
}

export async function joinCircleRoomByCode(inviteCode) {
  await ensureOnline();
  const user = await getCurrentUser();
  const displayName = await getCircleDisplayName(user);
  const code = normalizeInviteCode(inviteCode);
  if (!code) {
    throw new Error('Room not found.');
  }

  const { data: room, error } = await supabase.rpc('join_circle_room_by_code', {
    target_invite_code: code,
    participant_display_name: displayName,
  });
  if (error) {
    throw error;
  }
  if (!room) {
    throw new Error('Room not found.');
  }

  trackEvent('circle_room_joined', {
    room_type: room.room_type,
    visibility: room.visibility,
    source: 'invite_code',
  });
  return room;
}

export async function joinPublicCircleRoom(roomType) {
  const preset = getPublicCirclePreset(roomType);
  if (!preset) {
    throw new Error('Room not found.');
  }
  const room = await createCircleRoom(preset);
  trackEvent('circle_room_joined', {
    room_type: room.room_type,
    visibility: room.visibility,
    source: 'public_room',
  });
  return room;
}

export async function getCircleRoom(roomId) {
  await ensureOnline();
  const { data, error } = await supabase.from('circle_rooms').select(ROOM_COLUMNS).eq('id', roomId).maybeSingle();
  if (error) {
    throw error;
  }
  return data;
}

export async function getCircleParticipants(roomId) {
  await ensureOnline();
  const { data, error } = await supabase
    .from('circle_participants')
    .select(PARTICIPANT_COLUMNS)
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });
  if (error) {
    throw error;
  }
  return Array.isArray(data) ? data : [];
}

export async function updateCircleCommitment({
  roomId,
  commitmentText,
  commitmentVisibility = 'private',
  commitmentCategory = null,
} = {}) {
  await ensureOnline();
  const user = await getCurrentUser();
  const payload = {
    room_id: roomId,
    user_id: user.id,
    display_name: await getCircleDisplayName(user),
    commitment_text: String(commitmentText ?? '').trim() || null,
    commitment_visibility: normalizeCommitmentVisibility(commitmentVisibility),
    commitment_category: commitmentCategory ? String(commitmentCategory).trim() : null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('circle_participants')
    .upsert(payload, { onConflict: 'room_id,user_id' })
    .select(PARTICIPANT_COLUMNS)
    .single();
  if (error) {
    throw error;
  }

  trackEvent('circle_commitment_saved', {
    visibility: data.commitment_visibility,
    has_category: Boolean(data.commitment_category),
  });
  return data;
}

export async function updateCircleParticipantStatus({ roomId, status } = {}) {
  await ensureOnline();
  const user = await getCurrentUser();
  const nextStatus = normalizeParticipantStatus(status);
  const { data, error } = await supabase
    .from('circle_participants')
    .upsert(
      {
        room_id: roomId,
        user_id: user.id,
        display_name: await getCircleDisplayName(user),
        status: nextStatus,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'room_id,user_id' },
    )
    .select(PARTICIPANT_COLUMNS)
    .single();
  if (error) {
    throw error;
  }

  trackEvent('circle_status_updated', { status: nextStatus });
  return data;
}

export async function leaveCircleRoom(roomId) {
  await ensureOnline();
  const user = await getCurrentUser();
  const [room] = await Promise.all([getCircleRoom(roomId)]);
  const leftAt = new Date().toISOString();
  const { data, error } = await supabase
    .from('circle_participants')
    .update({
      status: 'left',
      left_at: leftAt,
      updated_at: leftAt,
    })
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .select(PARTICIPANT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  trackEvent('circle_left', {
    room_type: room?.room_type ?? 'unknown',
    visibility: room?.visibility ?? 'unknown',
    was_host: room?.host_user_id === user.id,
  });
  return data;
}

export function calculateLockedMinutes(room, participant) {
  const roomStartedAt = new Date(room?.started_at ?? participant?.joined_at ?? Date.now()).getTime();
  const participantJoinedAt = new Date(participant?.joined_at ?? room?.started_at ?? Date.now()).getTime();
  const startedAt = Math.max(
    Number.isFinite(roomStartedAt) ? roomStartedAt : 0,
    Number.isFinite(participantJoinedAt) ? participantJoinedAt : 0,
  );
  const endedAt = new Date(room?.ended_at ?? new Date().toISOString()).getTime();
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return 0;
  const rawMinutes = Math.max(0, Math.floor((endedAt - startedAt) / 60000));
  return Math.min(Number(room?.duration_minutes ?? rawMinutes), rawMinutes);
}

export async function startCircleRoom(roomId) {
  await ensureOnline();
  const user = await getCurrentUser();
  const startedAt = new Date().toISOString();
  const { data, error } = await supabase
    .from('circle_rooms')
    .update({
      status: 'active',
      started_at: startedAt,
      updated_at: startedAt,
    })
    .eq('id', roomId)
    .eq('host_user_id', user.id)
    .eq('status', 'waiting')
    .select(ROOM_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  await updateCircleParticipantStatus({ roomId, status: 'locked_in' });
  trackEvent('circle_room_started', {
    room_type: data.room_type,
    visibility: data.visibility,
    duration_minutes: data.duration_minutes,
  });
  return data;
}

export async function finishCircleRoom(roomId) {
  await ensureOnline();
  const user = await getCurrentUser();
  const endedAt = new Date().toISOString();
  const { data, error } = await supabase
    .from('circle_rooms')
    .update({
      status: 'complete',
      ended_at: endedAt,
      updated_at: endedAt,
    })
    .eq('id', roomId)
    .eq('host_user_id', user.id)
    .select(ROOM_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  trackEvent('circle_room_finished', {
    room_type: data.room_type,
    visibility: data.visibility,
    duration_minutes: data.duration_minutes,
  });
  return data;
}

export async function completeExpiredCircleRoom(roomId) {
  await ensureOnline();
  const { data, error } = await supabase.rpc('complete_expired_circle_room', {
    target_room_id: roomId,
  });
  if (error) {
    throw error;
  }
  if (data?.status === 'complete') {
    trackEvent('circle_expired_room_completed', {
      room_type: data?.room_type ?? 'unknown',
      visibility: data?.visibility ?? 'unknown',
    });
  }
  return data;
}

export async function saveCircleCheckin({ roomId, checkin } = {}) {
  await ensureOnline();
  const user = await getCurrentUser();
  const [room, participants] = await Promise.all([getCircleRoom(roomId), getCircleParticipants(roomId)]);
  const participant = participants.find((item) => item.user_id === user.id) ?? null;
  const lockedMinutes = calculateLockedMinutes(room, participant);
  const payload = {
    room_id: roomId,
    user_id: user.id,
    display_name: await getCircleDisplayName(user),
    status: participant?.status === 'joined' ? 'done' : participant?.status ?? 'done',
    completed_checkin: normalizeCheckin(checkin),
    locked_minutes: lockedMinutes,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('circle_participants')
    .upsert(payload, { onConflict: 'room_id,user_id' })
    .select(PARTICIPANT_COLUMNS)
    .single();

  if (error) {
    throw error;
  }

  trackEvent('circle_checkin_saved', {
    checkin: data.completed_checkin,
    locked_minutes_bucket: String(Math.min(data.locked_minutes ?? 0, 60)),
  });
  return data;
}

export async function completeCircleRoom(roomId) {
  await finishCircleRoom(roomId);
  return getCircleReceipt(roomId);
}

export async function getCircleReceipt(roomId) {
  const user = await getCurrentUser();
  const [room, participants] = await Promise.all([getCircleRoom(roomId), getCircleParticipants(roomId)]);
  const participant = participants.find((item) => item.user_id === user.id) ?? null;
  const safeParticipants = Array.isArray(participants) ? participants : [];
  const participantCount = safeParticipants.length;
  const activeOrJoinedCount = safeParticipants.filter((item) => item.status !== 'left').length;
  const doneCount = safeParticipants.filter(isDoneParticipant).length;
  const totalLockedMinutes = safeParticipants.reduce((sum, item) => {
    const minutes = Number(item?.locked_minutes ?? 0);
    return sum + (Number.isFinite(minutes) && minutes > 0 ? minutes : 0);
  }, 0);
  const currentUserCheckin = participant?.completed_checkin ?? 'Made progress';
  const currentUserLockedMinutes = Number(participant?.locked_minutes ?? 0);
  trackEvent('circle_receipt_viewed', {
    room_type: room?.room_type ?? 'unknown',
    status: participant?.status ?? 'unknown',
    people_joined: participantCount,
    people_done: doneCount,
  });
  return {
    room,
    participant,
    participants: safeParticipants,
    people_joined: participantCount,
    people_done: doneCount,
    participant_count: participantCount,
    active_or_joined_count: activeOrJoinedCount,
    done_count: doneCount,
    total_locked_minutes: totalLockedMinutes,
    current_user_checkin: currentUserCheckin,
    current_user_locked_minutes: Number.isFinite(currentUserLockedMinutes) ? Math.max(0, currentUserLockedMinutes) : 0,
    room_duration_minutes: Number(room?.duration_minutes ?? 0),
    room_title: room?.title ?? 'CIRCLE',
    room_type: room?.room_type ?? 'private',
    visibility: room?.visibility ?? 'private',
  };
}

export function subscribeToCircleRoom(roomId, handlers = {}) {
  if (!roomId) {
    return () => {};
  }

  const channel = supabase
    .channel(`circle-room-${roomId}`)
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'circle_rooms',
        filter: `id=eq.${roomId}`,
      },
      (payload) => {
        trackEvent('circle_realtime_update_received', { update_type: 'room' });
        handlers.onRoomChange?.(payload);
      },
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'circle_participants',
        filter: `room_id=eq.${roomId}`,
      },
      (payload) => {
        trackEvent('circle_realtime_update_received', { update_type: 'participant' });
        handlers.onParticipantsChange?.(payload);
      },
    )
    .subscribe((status, error) => {
      if (status === 'SUBSCRIBED') {
        handlers.onConnected?.();
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || error) {
        handlers.onError?.(error ?? new Error(`CIRCLE realtime ${status}`));
      }
    });

  return () => {
    void supabase.removeChannel(channel);
  };
}
