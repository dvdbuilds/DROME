import AsyncStorage from '@react-native-async-storage/async-storage';

import { supabase } from './supabase';
import { getTemplateSteps } from './templates';

const DEVICE_CACHE_KEY = 'breakdown_cache';

function normalizeTitle(title) {
  return String(title ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

async function getDeviceCache() {
  try {
    const raw = await AsyncStorage.getItem(DEVICE_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] device cache read failed:', error?.message ?? error);
    }
    return {};
  }
}

async function saveDeviceCache(normalizedTitle, steps) {
  try {
    const cache = await getDeviceCache();
    cache[normalizedTitle] = {
      steps,
      updated_at: new Date().toISOString(),
    };
    await AsyncStorage.setItem(DEVICE_CACHE_KEY, JSON.stringify(cache));
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] device cache write failed:', error?.message ?? error);
    }
  }
}

async function getSupabaseCache(normalizedTitle) {
  try {
    const { data, error } = await supabase
      .from('breakdown_cache')
      .select('steps')
      .eq('task_title_normalized', normalizedTitle)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return Array.isArray(data?.steps) ? data.steps : null;
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] supabase cache read skipped:', error?.message ?? error);
    }
    return null;
  }
}

async function saveSupabaseCache(normalizedTitle, steps) {
  try {
    await supabase.from('breakdown_cache').upsert(
      {
        task_title_normalized: normalizedTitle,
        steps,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'task_title_normalized' },
    );
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] supabase cache write skipped:', error?.message ?? error);
    }
  }
}

export async function getBreakdownSteps(task, userProfile = null) {
  const normalizedTitle = normalizeTitle(task?.title);

  if (!normalizedTitle) {
    return getTemplateSteps(task);
  }

  const supabaseSteps = await getSupabaseCache(normalizedTitle);
  if (supabaseSteps) {
    await saveDeviceCache(normalizedTitle, supabaseSteps);
    return supabaseSteps;
  }

  const deviceCache = await getDeviceCache();
  const deviceSteps = deviceCache[normalizedTitle]?.steps;
  if (Array.isArray(deviceSteps)) {
    return deviceSteps;
  }

  const isPremium = userProfile?.plan === 'premium' || userProfile?.is_premium === true;
  let steps = getTemplateSteps(task);

  if (isPremium) {
    // TODO: Call premium AI breakdown endpoint when it is available.
    steps = getTemplateSteps(task);
  }

  await saveDeviceCache(normalizedTitle, steps);
  void saveSupabaseCache(normalizedTitle, steps);

  return steps;
}
