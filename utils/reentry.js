import { getActiveQueue } from './taskManager';
import { supabase } from './supabase';

const REENTRY_HOURS = 48;

export async function ensureUserActivityRow(user) {
  const userId = typeof user === 'string' ? user : user?.id;
  if (!userId) {
    return null;
  }

  if (__DEV__) console.log('[reentry] ensure user id:', userId);

  const now = new Date().toISOString();
  const { data: existing, error: selectError } = await supabase
    .from('users')
    .select('id, email, last_active_at')
    .eq('id', userId)
    .maybeSingle();

  if (selectError) {
    throw selectError;
  }

  if (__DEV__) console.log('[reentry] existing last_active_at:', existing?.last_active_at ?? null);

  if (!existing) {
    const { data, error } = await supabase
      .from('users')
      .insert({
        id: userId,
        email: typeof user === 'string' ? null : user?.email ?? null,
        last_active_at: now,
      })
      .select('*')
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (__DEV__) console.log('[reentry] initialized last_active_at:', data?.last_active_at ?? now);
    return data;
  }

  if (!existing.last_active_at) {
    const { data, error } = await supabase
      .from('users')
      .update({ last_active_at: now })
      .eq('id', userId)
      .select('*')
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (__DEV__) console.log('[reentry] initialized last_active_at:', data?.last_active_at ?? now);
    return data;
  }

  return existing;
}

export async function getLastActiveAt(userId) {
  if (!userId) {
    return null;
  }

  if (__DEV__) console.log('[reentry] getLastActiveAt user id:', userId);

  const { data, error } = await supabase
    .from('users')
    .select('last_active_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (__DEV__) console.log('[reentry] getLastActiveAt value:', data?.last_active_at ?? null);
  return data?.last_active_at ?? null;
}

export function getHoursSinceLastActive(lastActiveAt) {
  if (!lastActiveAt) {
    return 0;
  }

  const lastActiveTime = new Date(lastActiveAt).getTime();
  if (Number.isNaN(lastActiveTime)) {
    return 0;
  }

  return Math.max(0, (Date.now() - lastActiveTime) / (1000 * 60 * 60));
}

export async function shouldShowReentry(userId) {
  const lastActiveAt = await getLastActiveAt(userId);
  if (__DEV__) console.log('[reentry] shouldShowReentry last_active_at:', lastActiveAt);

  if (!lastActiveAt) {
    return false;
  }

  return getHoursSinceLastActive(lastActiveAt) >= REENTRY_HOURS;
}

export async function updateLastActiveAt(userId) {
  if (!userId) {
    return { ok: false };
  }

  const lastActiveAt = new Date().toISOString();
  if (__DEV__) console.log('[reentry] updateLastActiveAt user id:', userId);

  const { data, error } = await supabase
    .from('users')
    .update({ last_active_at: lastActiveAt })
    .eq('id', userId)
    .select('last_active_at')
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data?.last_active_at) {
    await ensureUserActivityRow(userId);
    const { data: retryData, error: retryError } = await supabase
      .from('users')
      .update({ last_active_at: lastActiveAt })
      .eq('id', userId)
      .select('last_active_at')
      .maybeSingle();

    if (retryError) {
      throw retryError;
    }

    if (__DEV__) console.log('[reentry] updateLastActiveAt value:', retryData?.last_active_at ?? lastActiveAt);
    return { ok: true, lastActiveAt: retryData?.last_active_at ?? lastActiveAt };
  }

  if (__DEV__) console.log('[reentry] updateLastActiveAt value:', data?.last_active_at ?? lastActiveAt);

  return { ok: true, lastActiveAt: data?.last_active_at ?? lastActiveAt };
}

export async function getLowestDifficultyTask(userId) {
  if (!userId) {
    return null;
  }

  const { data, error } = await supabase
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'active')
    .not('difficulty', 'is', null)
    .order('difficulty', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(1);

  if (!error && data?.[0]) {
    return data[0];
  }

  const queue = await getActiveQueue(userId);
  return queue[0] ?? null;
}
