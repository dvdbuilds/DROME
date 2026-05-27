import AsyncStorage from '@react-native-async-storage/async-storage';

import { trackEvent } from './analytics';

const FIRST_USE_TIPS_KEY = 'drome_first_use_tips_seen';

export const FIRST_USE_TIP_KEYS = {
  brainDump: 'brain_dump',
  flowState: 'flow_state',
  circle: 'circle',
  insights: 'insights',
  rhythms: 'rhythms',
  nearbyReminders: 'nearby_reminders',
};

async function readTipState() {
  try {
    const raw = await AsyncStorage.getItem(FIRST_USE_TIPS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeTipState(state) {
  await AsyncStorage.setItem(FIRST_USE_TIPS_KEY, JSON.stringify(state ?? {}));
}

export async function hasSeenTip(tipKey) {
  if (!tipKey) return true;
  const state = await readTipState();
  return state[tipKey] === true;
}

export async function markTipSeen(tipKey) {
  if (!tipKey) return;
  const state = await readTipState();
  state[tipKey] = true;
  await writeTipState(state);
  trackEvent('first_use_tip_dismissed', { tip_key: tipKey });
}

export async function resetFirstUseTipsForDev() {
  if (!__DEV__) return { ok: false, reason: 'dev_only' };
  await AsyncStorage.removeItem(FIRST_USE_TIPS_KEY);
  trackEvent('first_use_tips_reset');
  return { ok: true };
}

export async function getTipState() {
  return readTipState();
}

export function trackTipViewed(tipKey) {
  if (!tipKey) return;
  trackEvent('first_use_tip_viewed', { tip_key: tipKey });
}
