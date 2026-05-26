import AsyncStorage from '@react-native-async-storage/async-storage';

export const ONBOARDING_COMPLETED_KEY = 'onboarding_completed';
export const ONBOARDING_INTENT_KEY = 'onboarding_intent';
export const PREFERRED_WORK_TIME_KEY = 'preferred_work_time';

export async function hasCompletedOnboarding() {
  return (await AsyncStorage.getItem(ONBOARDING_COMPLETED_KEY)) === 'true';
}

export async function setOnboardingIntent(intent) {
  if (!intent) return;
  await AsyncStorage.setItem(ONBOARDING_INTENT_KEY, String(intent));
}

export async function setPreferredWorkTime(value) {
  if (!value) return;
  await AsyncStorage.setItem(PREFERRED_WORK_TIME_KEY, String(value));
}

export async function markOnboardingCompleted() {
  await AsyncStorage.setItem(ONBOARDING_COMPLETED_KEY, 'true');
}
