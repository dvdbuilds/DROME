import AsyncStorage from '@react-native-async-storage/async-storage';

export const ONBOARDING_COMPLETED_KEY = 'onboarding_completed';
export const ONBOARDING_INTENT_KEY = 'onboarding_intent';
export const PREFERRED_WORK_TIME_KEY = 'preferred_work_time';
export const ONBOARDING_FIRST_TASK_DRAFT_KEY = 'onboarding_first_task_draft';
export const ONBOARDING_FIRST_RHYTHM_DRAFT_KEY = 'onboarding_first_rhythm_draft';
export const ONBOARDING_DESTINATION_KEY = 'onboarding_destination';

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

export async function setOnboardingFirstTaskDraft(value) {
  const text = String(value ?? '').trim();
  if (!text) return;
  await AsyncStorage.setItem(ONBOARDING_FIRST_TASK_DRAFT_KEY, text);
}

export const setFirstTaskDraft = setOnboardingFirstTaskDraft;

export async function getOnboardingFirstTaskDraft() {
  return (await AsyncStorage.getItem(ONBOARDING_FIRST_TASK_DRAFT_KEY)) ?? '';
}

export const getFirstTaskDraft = getOnboardingFirstTaskDraft;

export async function clearOnboardingFirstTaskDraft() {
  await AsyncStorage.removeItem(ONBOARDING_FIRST_TASK_DRAFT_KEY);
}

export const clearFirstTaskDraft = clearOnboardingFirstTaskDraft;

export async function setOnboardingFirstRhythmDraft(value) {
  const text = String(value ?? '').trim();
  if (!text) return;
  await AsyncStorage.setItem(ONBOARDING_FIRST_RHYTHM_DRAFT_KEY, text);
}

export const setFirstRhythmDraft = setOnboardingFirstRhythmDraft;

export async function getFirstRhythmDraft() {
  return (await AsyncStorage.getItem(ONBOARDING_FIRST_RHYTHM_DRAFT_KEY)) ?? '';
}

export async function clearFirstRhythmDraft() {
  await AsyncStorage.removeItem(ONBOARDING_FIRST_RHYTHM_DRAFT_KEY);
}

export async function setOnboardingDestination(destination) {
  if (!destination) return;
  await AsyncStorage.setItem(ONBOARDING_DESTINATION_KEY, String(destination));
}

export async function getOnboardingDestination() {
  return (await AsyncStorage.getItem(ONBOARDING_DESTINATION_KEY)) ?? '';
}

export async function markOnboardingCompleted() {
  await AsyncStorage.setItem(ONBOARDING_COMPLETED_KEY, 'true');
}
