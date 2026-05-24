import { trackEvent } from './analytics';
import { supabase } from './supabase';

const PROFILE_COLUMNS = 'user_id, display_name, username, avatar_url, created_at, updated_at';

function cleanOneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function isValidDisplayName(value) {
  const cleaned = cleanOneLine(value);
  return cleaned.length >= 2 && cleaned.length <= 24 && !/[\r\n]/.test(String(value ?? ''));
}

function normalizeDisplayName(value) {
  const cleaned = cleanOneLine(value);
  return isValidDisplayName(cleaned) ? cleaned : null;
}

function normalizeUsername(value) {
  const cleaned = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 24);
  return cleaned.length >= 2 ? cleaned : null;
}

async function getCurrentUser() {
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user?.id) {
    throw new Error('Sign in is required.');
  }
  return data.user;
}

function initialDisplayNameFromUser(user) {
  return normalizeDisplayName(
    user?.user_metadata?.full_name ||
      user?.user_metadata?.name ||
      null,
  );
}

export function getDisplayNameFallback(user) {
  return (
    normalizeDisplayName(user?.user_metadata?.full_name) ||
    normalizeDisplayName(user?.user_metadata?.name) ||
    'Someone'
  );
}

export async function getCurrentUserProfile() {
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return data;
}

export async function getOrCreateUserProfile() {
  const user = await getCurrentUser();
  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) {
    throw error;
  }
  if (data) {
    return data;
  }

  const now = new Date().toISOString();
  const payload = {
    user_id: user.id,
    display_name: initialDisplayNameFromUser(user),
    username: null,
    avatar_url: null,
    created_at: now,
    updated_at: now,
  };
  const { data: created, error: createError } = await supabase
    .from('profiles')
    .insert(payload)
    .select(PROFILE_COLUMNS)
    .single();
  if (createError) {
    throw createError;
  }
  return created;
}

export async function updateUserProfile({ displayName, username = null, avatarUrl = null } = {}) {
  const user = await getCurrentUser();
  const normalizedName = normalizeDisplayName(displayName);
  if (!normalizedName) {
    throw new Error('Display name must be 2-24 characters.');
  }
  const payload = {
    user_id: user.id,
    display_name: normalizedName,
    username: normalizeUsername(username),
    avatar_url: avatarUrl ? String(avatarUrl).trim() : null,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from('profiles')
    .upsert(payload, { onConflict: 'user_id' })
    .select(PROFILE_COLUMNS)
    .single();
  if (error) {
    throw error;
  }

  trackEvent('profile_display_name_saved', { has_display_name: true });
  return data;
}

export async function ensureDisplayName() {
  const profile = await getOrCreateUserProfile();
  return isValidDisplayName(profile?.display_name) ? profile : null;
}
