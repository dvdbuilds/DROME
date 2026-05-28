import AsyncStorage from '@react-native-async-storage/async-storage';

import { prewarmDeviceCache } from '@/ai/breakdown';
import { trackEvent } from './analytics';
import { isOnline } from './networkStatus';
import { supabase } from './supabase';

const PREWARM_STATUS_KEY = 'drome_cache_prewarm_status';
const PREWARM_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function readPrewarmStatus() {
  try {
    const raw = await AsyncStorage.getItem(PREWARM_STATUS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writePrewarmStatus(status) {
  await AsyncStorage.setItem(PREWARM_STATUS_KEY, JSON.stringify(status));
}

export async function getPrewarmStatus() {
  return readPrewarmStatus();
}

export async function shouldPrewarmCache() {
  const status = await readPrewarmStatus();
  const lastPrewarmAt = status?.lastPrewarmAt ? new Date(status.lastPrewarmAt).getTime() : 0;
  return !Number.isFinite(lastPrewarmAt) || Date.now() - lastPrewarmAt > PREWARM_INTERVAL_MS;
}

export async function prewarmBreakdownCache({ limit = 50, force = false, source = 'app_open' } = {}) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const online = await isOnline();
  if (!online) {
    return { ok: false, reason: 'offline', count: 0 };
  }

  if (!force && !(await shouldPrewarmCache())) {
    const status = await readPrewarmStatus();
    return { ok: true, skipped: true, reason: 'fresh', count: status?.count ?? 0 };
  }

  try {
    const { data: userData } = await supabase.auth.getUser();
    const userId = userData?.user?.id ?? null;
    if (!userId) {
      return { ok: false, reason: 'missing_user', count: 0 };
    }
    trackEvent('cache_prewarm_started', { source, prewarm_count: 0 });
    const prewarmResult = await prewarmDeviceCache(userId, { limit: safeLimit });
    if (!prewarmResult.ok) {
      throw new Error(prewarmResult.reason ?? 'prewarm_failed');
    }
    const status = {
      lastPrewarmAt: new Date().toISOString(),
      count: prewarmResult.count ?? 0,
      source,
    };
    await writePrewarmStatus(status);
    trackEvent('cache_prewarm_completed', { source, prewarm_count: prewarmResult.count ?? 0 });
    return { ok: true, reason: null, count: prewarmResult.count ?? 0, status };
  } catch (error) {
    const status = {
      lastPrewarmAt: null,
      lastError: 'prewarm_failed',
      source,
    };
    await writePrewarmStatus(status);
    trackEvent('cache_prewarm_failed', { source, prewarm_count: 0 });
    if (__DEV__) {
      console.warn('[cache-prewarm] skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'prewarm_failed', count: 0 };
  }
}
