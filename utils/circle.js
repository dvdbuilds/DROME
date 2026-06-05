import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';
import { getDisplayNameFallback, getOrCreateUserProfile, isValidDisplayName } from './profile';
import { supabase } from './supabase';
import { isPremium } from './subscription';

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

const PUBLIC_MATCHING_CONFIG = {
  study_sprint: {
    maxParticipants: 12,
    waitingRoomAgeLimitMinutes: 15,
    activeJoinGraceMinutes: 5,
  },
  deep_work: {
    maxParticipants: 10,
    waitingRoomAgeLimitMinutes: 20,
    activeJoinGraceMinutes: 8,
  },
  night_grind: {
    maxParticipants: 10,
    waitingRoomAgeLimitMinutes: 30,
    activeJoinGraceMinutes: 10,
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

function latestTimestamp(participant) {
  const updatedAt = new Date(participant?.updated_at ?? participant?.joined_at ?? participant?.created_at ?? 0).getTime();
  return Number.isFinite(updatedAt) ? updatedAt : 0;
}

function dedupeParticipantsByUser(list) {
  const byKey = new Map();
  (Array.isArray(list) ? list : []).forEach((participant) => {
    const key = participant?.user_id || participant?.id;
    if (!key) return;
    const existing = byKey.get(key);
    if (!existing || latestTimestamp(participant) >= latestTimestamp(existing)) {
      byKey.set(key, participant);
    }
  });
  return Array.from(byKey.values());
}

function activeParticipantCount(list) {
  return dedupeParticipantsByUser(list).filter((participant) => participant.status !== 'left').length;
}

function participantCountBucket(count) {
  const number = Number(count ?? 0);
  if (number <= 0) return '0';
  if (number <= 3) return '1_3';
  if (number <= 6) return '4_6';
  if (number <= 10) return '7_10';
  return '11_plus';
}

function publicCountAnalyticsBucket(count) {
  const number = Number(count ?? 0);
  if (number <= 0) return '0';
  if (number === 1) return '1';
  if (number <= 5) return '2_5';
  if (number <= 10) return '6_10';
  return '10_plus';
}

function publicCountLabel(count) {
  const number = Number(count ?? 0);
  if (number <= 0) return 'Quiet room';
  if (number === 1) return '1 person here';
  return `${number} people here`;
}

function minutesSince(value, now = Date.now()) {
  const timestamp = new Date(value ?? 0).getTime();
  if (!Number.isFinite(timestamp) || timestamp <= 0) return Infinity;
  return Math.max(0, (now - timestamp) / 60000);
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
    left_at: status === 'left' ? new Date().toISOString() : null,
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
  if (privateRoom && !(await isPremium(user.id))) {
    throw new Error('Premium is needed to host private CIRCLE rooms.');
  }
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
  void trackBehavioralEvent('circle_joined', {
    userId: user.id,
    circle_room_id: payload.id,
    source: 'create_room',
    metadata: {
      room_type: payload.room_type,
      visibility: payload.visibility,
      is_host: true,
    },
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
  void trackBehavioralEvent('circle_joined', {
    userId: user.id,
    circle_room_id: room.id,
    source: 'invite_code',
    metadata: {
      room_type: room.room_type,
      visibility: room.visibility,
    },
  });
  return room;
}

export async function joinPublicCircleRoom(roomType) {
  const preset = getPublicCirclePreset(roomType);
  if (!preset) {
    throw new Error('Room not found.');
  }
  await ensureOnline();
  const user = await getCurrentUser();
  const displayName = await getCircleDisplayName(user);
  const config = PUBLIC_MATCHING_CONFIG[preset.roomType] ?? PUBLIC_MATCHING_CONFIG.deep_work;
  const { data: candidates, error } = await supabase
    .from('circle_rooms')
    .select(ROOM_COLUMNS)
    .eq('visibility', 'public')
    .eq('room_type', preset.roomType)
    .in('status', ['waiting', 'active'])
    .order('created_at', { ascending: true })
    .limit(20);

  if (error) {
    throw error;
  }

  if (__DEV__) {
    console.log('[circle-public-match] candidates found', {
      roomType: preset.roomType,
      count: Array.isArray(candidates) ? candidates.length : 0,
    });
  }

  const now = Date.now();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    let skipReason = null;
    if (candidate.status === 'waiting') {
      const waitingAge = minutesSince(candidate.created_at, now);
      if (waitingAge > config.waitingRoomAgeLimitMinutes) {
        skipReason = 'waiting_room_old';
      }
    } else if (candidate.status === 'active') {
      const elapsedMinutes = minutesSince(candidate.started_at, now);
      const durationMinutes = Number(candidate.duration_minutes ?? preset.durationMinutes);
      if (!candidate.started_at || elapsedMinutes >= durationMinutes) {
        skipReason = 'active_room_expired';
      } else if (elapsedMinutes > config.activeJoinGraceMinutes) {
        skipReason = 'active_join_grace_elapsed';
      }
    }

    if (skipReason) {
      if (__DEV__) {
        console.log('[circle-public-match] skipped room reason', {
          roomType: preset.roomType,
          reason: skipReason,
          status: candidate.status,
        });
      }
      continue;
    }

    const participants = dedupeParticipantsByUser(await getCircleParticipants(candidate.id));
    const activeCount = activeParticipantCount(participants);
    const existingParticipant = participants.find((participant) => participant.user_id === user.id);
    const nextActiveCount = activeCount + (existingParticipant?.status && existingParticipant.status !== 'left' ? 0 : 1);
    if (nextActiveCount > config.maxParticipants) {
      if (__DEV__) {
        console.log('[circle-public-match] skipped room reason', {
          roomType: preset.roomType,
          reason: 'max_participants',
          status: candidate.status,
        });
      }
      continue;
    }

    await addParticipant({ roomId: candidate.id, user, displayName, status: 'joined' });
    if (__DEV__) {
      console.log('[circle-public-match] selected existing room', {
        roomType: preset.roomType,
        status: candidate.status,
        activeCount: nextActiveCount,
      });
    }
    trackEvent('circle_public_room_matched', {
      room_type: candidate.room_type,
      matched_existing: true,
      status_joined: candidate.status,
      participant_count_bucket: participantCountBucket(nextActiveCount),
    });
    trackEvent('circle_room_joined', {
      room_type: candidate.room_type,
      visibility: candidate.visibility,
      source: 'public_room',
    });
    void trackBehavioralEvent('circle_joined', {
      userId: user.id,
      circle_room_id: candidate.id,
      source: 'public_room',
      metadata: {
        room_type: candidate.room_type,
        visibility: candidate.visibility,
        matched_existing: true,
      },
    });
    return candidate;
  }

  const room = await createCircleRoom(preset);
  if (__DEV__) {
    console.log('[circle-public-match] created new room', { roomType: preset.roomType });
  }
  trackEvent('circle_public_room_matched', {
    room_type: room.room_type,
    matched_existing: false,
    status_joined: 'new',
    participant_count_bucket: participantCountBucket(1),
  });
  trackEvent('circle_room_joined', {
    room_type: room.room_type,
    visibility: room.visibility,
    source: 'public_room',
  });
  void trackBehavioralEvent('circle_joined', {
    userId: user.id,
    circle_room_id: room.id,
    source: 'public_room',
    metadata: {
      room_type: room.room_type,
      visibility: room.visibility,
      matched_existing: false,
    },
  });
  return room;
}

export async function getPublicCircleRoomCounts() {
  await ensureOnline();
  const { data: candidates, error } = await supabase
    .from('circle_rooms')
    .select(ROOM_COLUMNS)
    .eq('visibility', 'public')
    .in('room_type', Object.keys(ROOM_PRESETS))
    .in('status', ['waiting', 'active'])
    .order('created_at', { ascending: true })
    .limit(60);

  if (error) {
    if (__DEV__) {
      console.warn('[circle-public-counts] error', { code: error.code, message: error.message });
    }
    throw error;
  }

  const counts = Object.keys(ROOM_PRESETS).reduce((acc, roomType) => {
    acc[roomType] = {
      activeCount: 0,
      roomCount: 0,
      label: 'Quiet room',
    };
    return acc;
  }, {});

  const now = Date.now();
  for (const room of Array.isArray(candidates) ? candidates : []) {
    const config = PUBLIC_MATCHING_CONFIG[room.room_type];
    const preset = ROOM_PRESETS[room.room_type];
    if (!config || !preset) continue;

    if (room.status === 'waiting') {
      const waitingAge = minutesSince(room.created_at, now);
      if (waitingAge > config.waitingRoomAgeLimitMinutes) continue;
    } else if (room.status === 'active') {
      const elapsedMinutes = minutesSince(room.started_at, now);
      const durationMinutes = Number(room.duration_minutes ?? preset.durationMinutes);
      if (!room.started_at || elapsedMinutes >= durationMinutes) continue;
    }

    const activeCount = activeParticipantCount(await getCircleParticipants(room.id));
    if (activeCount <= 0) continue;

    counts[room.room_type].roomCount += 1;
    counts[room.room_type].activeCount += activeCount;
  }

  Object.keys(counts).forEach((roomType) => {
    counts[roomType].label = publicCountLabel(counts[roomType].activeCount);
  });

  if (__DEV__) {
    console.log('[circle-public-counts] loaded', {
      study_sprint: counts.study_sprint.activeCount,
      deep_work: counts.deep_work.activeCount,
      night_grind: counts.night_grind.activeCount,
    });
  }

  trackEvent('circle_public_counts_loaded', {
    study_sprint_bucket: publicCountAnalyticsBucket(counts.study_sprint.activeCount),
    deep_work_bucket: publicCountAnalyticsBucket(counts.deep_work.activeCount),
    night_grind_bucket: publicCountAnalyticsBucket(counts.night_grind.activeCount),
  });

  return counts;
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
  void trackBehavioralEvent('circle_started', {
    userId: user.id,
    circle_room_id: data.id,
    source: data.visibility,
    metadata: {
      room_type: data.room_type,
      visibility: data.visibility,
      duration_minutes: data.duration_minutes,
    },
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
    .eq('status', 'active')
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
  void trackBehavioralEvent('circle_completed', {
    userId: user.id,
    circle_room_id: data.id,
    source: data.visibility,
    metadata: {
      room_type: data.room_type,
      visibility: data.visibility,
      duration_minutes: data.duration_minutes,
    },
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
    void trackBehavioralEvent('circle_completed', {
      circle_room_id: data.id,
      source: 'expired_room',
      metadata: {
        room_type: data?.room_type ?? 'unknown',
        visibility: data?.visibility ?? 'unknown',
      },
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
  const safeParticipants = dedupeParticipantsByUser(participants);
  const participant = safeParticipants.find((item) => item.user_id === user.id) ?? null;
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
