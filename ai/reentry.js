import AsyncStorage from '@react-native-async-storage/async-storage';

const STATIC_REENTRY_MESSAGE = {
  headline: "You're back.",
  body: 'No catch-up needed. Just one thing.',
};
const CACHE_KEY = 'reentry_message_cache';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function getReentryMessage({ isPremium = false } = {}) {
  if (!isPremium) {
    return STATIC_REENTRY_MESSAGE;
  }

  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    const cached = raw ? JSON.parse(raw) : null;
    if (cached?.message && Date.now() - cached.created_at < CACHE_TTL_MS) {
      return cached.message;
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('[reentry] message cache read skipped:', error?.message ?? error);
    }
  }

  // TODO: Call Supabase Edge Function `generate-reentry-message`.
  // Send behavioral profile context, days away, time of day, last task worked on,
  // and peak hours. Do not call AI providers directly from the mobile app.
  return STATIC_REENTRY_MESSAGE;
}
