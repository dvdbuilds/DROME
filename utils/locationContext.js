import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';

import { trackEvent } from './analytics';

const LOCATION_CONTEXT_SETTINGS_KEY = 'drome_location_context_settings';

export const LOCATION_CONTEXT_CATEGORIES = [
  'groceries',
  'pharmacy',
  'gym',
  'library',
  'bank',
  'campus',
  'errands',
];

const DEFAULT_CATEGORIES = {
  groceries: true,
  pharmacy: true,
  gym: false,
  library: false,
  bank: false,
  campus: false,
  errands: true,
};

const ALL_CATEGORIES_ENABLED = Object.fromEntries(
  LOCATION_CONTEXT_CATEGORIES.map((category) => [category, true]),
);

const DEFAULT_SETTINGS = {
  enabled: false,
  permission_status: 'unknown',
  categories_enabled: DEFAULT_CATEGORIES,
  last_permission_prompt_at: null,
};

function normalizePermissionStatus(status) {
  if (status === Location.PermissionStatus.GRANTED || status === 'granted') {
    return 'granted';
  }
  if (status === Location.PermissionStatus.DENIED || status === 'denied') {
    return 'denied';
  }
  if (status === 'limited') {
    return 'limited';
  }
  return 'unknown';
}

const CATEGORY_PATTERNS = [
  {
    category: 'groceries',
    pattern: /\b(grocery|groceries|supermarket|foodstuff|market|buy food)\b/i,
  },
  {
    category: 'pharmacy',
    pattern: /\b(medicine|pharmacy|drug|prescription)\b/i,
  },
  {
    category: 'gym',
    pattern: /\b(gym|workout|exercise|train|training)\b/i,
  },
  {
    category: 'library',
    pattern: /\b(library|study|read|reading)\b/i,
  },
  {
    category: 'bank',
    pattern: /\b(bank|atm|deposit|withdraw)\b/i,
  },
  {
    category: 'campus',
    pattern: /\b(class|lecture|assignment|school|campus)\b/i,
  },
  {
    category: 'errands',
    pattern: /\b(buy|pick up|pickup|collect|drop off|repair)\b/i,
  },
];

function mergeSettings(settings = {}) {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    categories_enabled: {
      ...DEFAULT_CATEGORIES,
      ...(settings.categories_enabled ?? {}),
    },
  };
}

function result(reason, extra = {}) {
  return { ok: false, reason, ...extra };
}

function getTaskText(task = {}) {
  return String(task.title ?? task.name ?? task.data?.title ?? task.data?.name ?? '').trim();
}

function getTaskId(task = {}) {
  return task.id ?? task.remote_id ?? task.local_id ?? task.data?.id ?? task.data?.local_id ?? null;
}

function isInactiveTask(task = {}) {
  const status = String(task.status ?? task.data?.status ?? '').trim().toLowerCase();
  return (
    Boolean(task.deleted_at ?? task.archived_at ?? task.data?.deleted_at ?? task.data?.archived_at) ||
    ['completed', 'complete', 'done', 'archived', 'deleted'].includes(status)
  );
}

export async function getLocationContextSettings() {
  try {
    const raw = await AsyncStorage.getItem(LOCATION_CONTEXT_SETTINGS_KEY);
    return mergeSettings(raw ? JSON.parse(raw) : {});
  } catch (error) {
    if (__DEV__) {
      console.warn('[location-context] settings read skipped:', error?.message ?? error);
    }
    return DEFAULT_SETTINGS;
  }
}

export async function updateLocationContextSettings(partial = {}) {
  const current = await getLocationContextSettings();
  const next = mergeSettings({
    ...current,
    ...partial,
    categories_enabled: {
      ...current.categories_enabled,
      ...(partial.categories_enabled ?? {}),
    },
  });
  await AsyncStorage.setItem(LOCATION_CONTEXT_SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export async function isLocationContextEnabled() {
  const settings = await getLocationContextSettings();
  return settings.enabled === true && settings.permission_status === 'granted';
}

export async function getLocationPermissionStatus() {
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    return {
      ok: true,
      status: normalizePermissionStatus(permission.status),
      canAskAgain: permission.canAskAgain ?? true,
      granted: permission.granted === true,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[location-context] permission status skipped:', error?.message ?? error);
    }
    return result('location_unavailable', { status: 'unknown' });
  }
}

export async function requestLocationContextPermission() {
  trackEvent('location_permission_requested');
  const promptedAt = new Date().toISOString();
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    const status = normalizePermissionStatus(permission.status);
    const granted = status === 'granted';
    const settings = await updateLocationContextSettings({
      enabled: granted,
      permission_status: status,
      categories_enabled: granted ? ALL_CATEGORIES_ENABLED : undefined,
      last_permission_prompt_at: promptedAt,
    });

    return {
      ok: true,
      status,
      granted,
      settings,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[location-context] permission request skipped:', error?.message ?? error);
    }
    const settings = await updateLocationContextSettings({
      enabled: false,
      permission_status: 'unknown',
      last_permission_prompt_at: promptedAt,
    });
    return result('location_unavailable', { status: 'unknown', settings });
  }
}

export async function getNearbyReminderCategories() {
  const settings = await getLocationContextSettings();
  return settings.categories_enabled;
}

export async function setNearbyReminderCategories(categories = {}) {
  return updateLocationContextSettings({
    categories_enabled: Object.fromEntries(
      LOCATION_CONTEXT_CATEGORIES.map((category) => [
        category,
        categories[category] ?? DEFAULT_CATEGORIES[category],
      ]),
    ),
  });
}

export function inferLocationCategoryFromTask(task = {}) {
  const text = getTaskText(task);
  if (!text) {
    return null;
  }

  const match = CATEGORY_PATTERNS.find(({ pattern }) => pattern.test(text));
  return match?.category ?? null;
}

export function getLocationCategoriesForTask(task = {}) {
  const category = inferLocationCategoryFromTask(task);
  return category ? [category] : [];
}

export async function getNearbyReminderCandidates(tasks = []) {
  const settings = await getLocationContextSettings();
  const enabledCategories = settings.categories_enabled ?? DEFAULT_CATEGORIES;

  const candidates = tasks
    .filter((task) => !isInactiveTask(task))
    .map((task) => {
      const taskId = getTaskId(task);
      const category = inferLocationCategoryFromTask(task);
      if (!taskId || !category || enabledCategories[category] !== true) {
        return null;
      }

      return {
        taskId,
        category,
        confidence: 'rule',
      };
    })
    .filter(Boolean);

  return candidates;
}

export async function enableLocationContext() {
  const permission = await requestLocationContextPermission();
  if (permission.ok && permission.status === 'granted') {
    trackEvent('location_permission_granted');
    trackEvent('location_context_enabled');
    return updateLocationContextSettings({
      enabled: true,
      permission_status: 'granted',
      categories_enabled: ALL_CATEGORIES_ENABLED,
    });
  }

  trackEvent('location_permission_denied', { reason: permission.reason ?? 'not_granted' });
  return updateLocationContextSettings({
    enabled: false,
    permission_status: permission.status ?? 'unknown',
  });
}

export async function disableLocationContext() {
  trackEvent('location_context_disabled');
  return updateLocationContextSettings({ enabled: false });
}
