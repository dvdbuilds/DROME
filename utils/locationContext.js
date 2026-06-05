import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';

import { analyzeTaskActionability, getActionabilityPrompt } from './actionability';
import { trackEvent } from './analytics';
import { trackBehavioralEvent } from './behavioralEvents';
import { getNotificationPermissionStatus, scheduleLocalNotification } from './notifications';

const LOCATION_CONTEXT_SETTINGS_KEY = 'drome_location_context_settings';
const NEARBY_REMINDER_LAST_SENT_KEY = 'nearby_reminder_last_sent';
const NEARBY_REMINDER_THROTTLE_MS = 2 * 60 * 60 * 1000;
const NEARBY_ITEM_THROTTLE_MS = 6 * 60 * 60 * 1000;
const NEARBY_PLACE_THROTTLE_MS = 45 * 60 * 1000;

export const LOCATION_CONTEXT_CATEGORIES = [
  'groceries',
  'pharmacy',
  'gym',
  'library',
  'bank',
  'campus',
  'auto',
  'errands',
];

const DEFAULT_CATEGORIES = {
  groceries: true,
  pharmacy: true,
  gym: false,
  library: false,
  bank: false,
  campus: false,
  auto: true,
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
    pattern: /\b(grocery|groceries|supermarket|foodstuff|food shopping|market|buy food)\b/i,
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
    pattern: /\b(library|study|read|reading|print|printing)\b/i,
  },
  {
    category: 'bank',
    pattern: /\b(bank|atm|cash|deposit|withdraw)\b/i,
  },
  {
    category: 'campus',
    pattern: /\b(class|lecture|assignment|school|campus)\b/i,
  },
  {
    category: 'auto',
    pattern: /\b(fuel|gas station|petrol|mechanic|car wash|fix (?:the )?car|service (?:the )?car)\b/i,
  },
  {
    category: 'errands',
    pattern: /\b(buy|pick up|pickup|collect|drop off|repair)\b/i,
  },
];

const OPPORTUNITY_ALIASES = [
  {
    category: 'groceries',
    pattern: /\b(grocery|groceries|supermarket|market|food|food shopping|store)\b/i,
  },
  {
    category: 'pharmacy',
    pattern: /\b(pharmacy|chemist|medicine|drugstore|prescription)\b/i,
  },
  {
    category: 'gym',
    pattern: /\b(gym|fitness|workout|exercise)\b/i,
  },
  {
    category: 'library',
    pattern: /\b(library|study room|reading room|printing shop|print shop)\b/i,
  },
  {
    category: 'campus',
    pattern: /\b(school|campus|university|college|class|lecture)\b/i,
  },
  {
    category: 'bank',
    pattern: /\b(bank|atm|cash)\b/i,
  },
  {
    category: 'auto',
    pattern: /\b(gas|fuel|petrol|mechanic|auto|car wash|service station)\b/i,
  },
  {
    category: 'errands',
    pattern: /\b(post office|repair|pickup|pick up|drop off|shop|store|errand)\b/i,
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

function safeTaskTitle(task = {}) {
  const title = getTaskText(task).replace(/\s+/g, ' ').trim();
  if (!title) return 'this next action';
  return title.length > 72 ? `${title.slice(0, 69).trim()}...` : title;
}

function nearbyPlaceLabel(opportunity = {}) {
  if (opportunity.placeName) {
    return String(opportunity.placeName).trim().slice(0, 80);
  }
  const type = String(opportunity.placeType ?? '').replace(/[_-]+/g, ' ').trim();
  if (type) return type;
  switch (opportunity.category) {
    case 'groceries':
      return 'a grocery store';
    case 'pharmacy':
      return 'a pharmacy';
    case 'gym':
      return 'a gym';
    case 'library':
      return 'a library';
    case 'bank':
      return 'a bank or ATM';
    case 'campus':
      return 'a study spot';
    case 'auto':
      return 'a useful car stop';
    default:
      return 'a useful place';
  }
}

function isInactiveTask(task = {}) {
  const status = String(task.status ?? task.data?.status ?? '').trim().toLowerCase();
  return (
    Boolean(task.deleted_at ?? task.archived_at ?? task.data?.deleted_at ?? task.data?.archived_at) ||
    ['completed', 'complete', 'done', 'archived', 'deleted'].includes(status)
  );
}

function normalizeCategory(category) {
  const normalized = String(category ?? '').trim().toLowerCase();
  return LOCATION_CONTEXT_CATEGORIES.includes(normalized) ? normalized : null;
}

function getTaskSource(task = {}) {
  return String(task.source ?? task.data?.source ?? task.metadata?.source ?? '').trim().toLowerCase();
}

function explicitLocationCategory(task = {}) {
  return (
    normalizeCategory(task.location_category) ??
    normalizeCategory(task.nearby_category) ??
    normalizeCategory(task.place_category) ??
    normalizeCategory(task.location_context_category) ??
    normalizeCategory(task.metadata?.location_category) ??
    normalizeCategory(task.metadata?.nearby_category) ??
    normalizeCategory(task.data?.location_category) ??
    normalizeCategory(task.data?.nearby_category) ??
    normalizeCategory(task.data?.place_category) ??
    normalizeCategory(task.data?.location_context_category) ??
    normalizeCategory(task.data?.metadata?.location_category) ??
    normalizeCategory(task.data?.metadata?.nearby_category) ??
    normalizeCategory(task.category ?? task.data?.category)
  );
}

function normalizeOpportunityCategory({ category, placeName, placeType } = {}) {
  const direct = normalizeCategory(category);
  if (direct) return direct;

  const text = [category, placeName, placeType]
    .filter(Boolean)
    .join(' ')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!text) return null;

  return OPPORTUNITY_ALIASES.find(({ pattern }) => pattern.test(text))?.category ?? null;
}

function getTaskActionability(task = {}) {
  if (task.is_actionable === false || task.data?.is_actionable === false) {
    const reason = task.non_actionable_reason ?? task.data?.non_actionable_reason ?? 'too_vague';
    return {
      isActionable: false,
      reason,
      prompt: getActionabilityPrompt(reason),
    };
  }
  return analyzeTaskActionability(getTaskText(task));
}

function hasClearLocalStep(task = {}) {
  if (Array.isArray(task.micro_steps ?? task.data?.micro_steps) && (task.micro_steps ?? task.data?.micro_steps).length > 0) {
    return true;
  }
  if (Number(task.estimated_minutes ?? task.data?.estimated_minutes) > 0) {
    return true;
  }
  return /\b(buy|pick up|pickup|collect|drop off|go to|visit|call|bring|return|repair|deposit|withdraw|study|read|workout|train)\b/i.test(
    getTaskText(task),
  );
}

function scoreNearbyCandidate(task = {}, category) {
  const actionability = getTaskActionability(task);
  let score = taskTimingScore(task);
  const reasons = [];

  if (actionability.isActionable) {
    score += 8;
    reasons.push('actionable');
  } else {
    score -= 3;
    reasons.push('needs_next_step');
  }

  if (hasClearLocalStep(task)) {
    score += 4;
    reasons.push('clear_step');
  }

  const explicitCategory = normalizeCategory(task.category ?? task.data?.category);
  if (explicitCategory === category) {
    score += 3;
    reasons.push('category_match');
  }

  const skipCount = Math.max(0, Number(task.skip_count ?? task.data?.skip_count ?? 0) || 0);
  if (skipCount > 0) {
    score -= Math.min(4, skipCount);
    reasons.push('recently_deferred');
  }

  return { score, reasons, actionability };
}

function taskTimingScore(task = {}) {
  const dueDate = task.due_date ?? task.data?.due_date;
  const dueTime = task.due_time ?? task.data?.due_time;
  const preferredTime = String(task.preferred_time ?? task.data?.preferred_time ?? '').toLowerCase();
  let score = 0;
  if (dueDate) score += 3;
  if (dueTime) score += 2;
  if (preferredTime && preferredTime !== 'anytime') score += 1;
  return score;
}

async function getNearbyThrottleState() {
  try {
    const raw = await AsyncStorage.getItem(NEARBY_REMINDER_LAST_SENT_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function setNearbyThrottleState(nextState) {
  await AsyncStorage.setItem(NEARBY_REMINDER_LAST_SENT_KEY, JSON.stringify(nextState ?? {}));
}

async function isNearbyReminderThrottled(category) {
  const throttleState = await getNearbyThrottleState();
  const lastSent = throttleState[category];
  if (!lastSent) {
    return false;
  }

  const lastSentAt = new Date(lastSent).getTime();
  return Number.isFinite(lastSentAt) && Date.now() - lastSentAt < NEARBY_REMINDER_THROTTLE_MS;
}

function throttleKey(prefix, value) {
  const safe = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '_')
    .slice(0, 80);
  return safe ? `${prefix}:${safe}` : null;
}

async function getNearbyThrottleEntry(key) {
  if (!key) return null;
  const throttleState = await getNearbyThrottleState();
  const value = throttleState[key];
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function isNearbyKeyThrottled(key, windowMs) {
  const entry = await getNearbyThrottleEntry(key);
  if (!entry) return false;
  return Date.now() - entry.getTime() < windowMs;
}

async function markNearbyReminderSent(category, details = {}) {
  const throttleState = await getNearbyThrottleState();
  throttleState[category] = new Date().toISOString();
  const itemKey = throttleKey('task', details.taskId);
  const placeKey = throttleKey('place', details.placeKey);
  if (itemKey) throttleState[itemKey] = new Date().toISOString();
  if (placeKey) throttleState[placeKey] = new Date().toISOString();
  await setNearbyThrottleState(throttleState);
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

export async function getCurrentForegroundLocation() {
  if (!(await isLocationContextEnabled())) {
    return result('disabled');
  }

  const permission = await getLocationPermissionStatus();
  if (!permission.ok || permission.status !== 'granted') {
    return result('permission_needed', { status: permission.status ?? 'unknown' });
  }

  try {
    const location = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    return {
      ok: true,
      location,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[location-context] foreground location skipped:', error?.message ?? error);
    }
    return result('location_unavailable');
  }
}

export function buildNearbyReminderOpportunity({
  category,
  placeName = null,
  placeType = null,
  distanceMeters = null,
  source = 'manual_test',
} = {}) {
  const normalizedCategory = normalizeOpportunityCategory({ category, placeName, placeType });
  if (!normalizedCategory) {
    return null;
  }

  const distance = Number(distanceMeters);
  return {
    category: normalizedCategory,
    placeName: placeName ? String(placeName).trim().slice(0, 80) : null,
    placeType: placeType ? String(placeType).trim().slice(0, 80) : null,
    distanceMeters: Number.isFinite(distance) && distance >= 0 ? distance : null,
    source: source === 'future_places_provider' ? 'future_places_provider' : 'manual_test',
  };
}

export function inferLocationCategoryFromTask(task = {}) {
  const text = getTaskText(task);
  const explicit = explicitLocationCategory(task);
  if (explicit) return explicit;
  if (getTaskSource(task) === 'calendar_import') {
    return null;
  }
  if (!text) return null;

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
      const scoring = scoreNearbyCandidate(task, category);

      return {
        taskId,
        category,
        confidence: 'rule',
        isActionable: scoring.actionability.isActionable,
        reason: scoring.actionability.reason ?? null,
        score: scoring.score,
      };
    })
    .filter(Boolean);

  return candidates;
}

export async function chooseBestNearbyReminderCandidate({ tasks = [], opportunity } = {}) {
  const normalizedOpportunity =
    opportunity && normalizeCategory(opportunity.category) ? opportunity : null;
  if (!normalizedOpportunity) {
    return null;
  }

  const candidates = await getNearbyReminderCandidates(tasks);
  const matchingCandidates = candidates.filter(
    (candidate) => candidate.category === normalizedOpportunity.category,
  );
  if (matchingCandidates.length === 0) {
    return null;
  }

  const sorted = [...matchingCandidates].sort((a, b) => b.score - a.score);

  const selected = sorted[0] ?? null;
  if (!selected) return null;
  const task = tasks.find((item) => getTaskId(item) === selected.taskId) ?? null;
  const scoring = task ? scoreNearbyCandidate(task, selected.category) : null;
  return {
    ...selected,
    task,
    actionability: scoring?.actionability ?? null,
    reasons: scoring?.reasons ?? [],
  };
}

export async function sendNearbyReminderForCandidate({ candidate, opportunity } = {}) {
  if (!candidate?.taskId || !opportunity?.category) {
    return result('missing_candidate');
  }
  if (candidate.task && isInactiveTask(candidate.task)) {
    return result('inactive_task');
  }

  const category = normalizeCategory(opportunity.category);
  if (!category) {
    return result('invalid_category');
  }

  if (await isNearbyReminderThrottled(category)) {
    trackEvent('nearby_reminder_throttled', {
      category,
      source: opportunity.source ?? 'manual_test',
      result: 'category_throttled',
    });
    return result('throttled');
  }

  const itemKey = throttleKey('task', candidate.taskId);
  if (await isNearbyKeyThrottled(itemKey, NEARBY_ITEM_THROTTLE_MS)) {
    trackEvent('nearby_reminder_throttled', {
      category,
      source: opportunity.source ?? 'manual_test',
      result: 'task_throttled',
    });
    return result('throttled');
  }

  const placeKey = throttleKey('place', `${category}:${opportunity.placeName ?? opportunity.placeType ?? 'nearby'}`);
  if (await isNearbyKeyThrottled(placeKey, NEARBY_PLACE_THROTTLE_MS)) {
    trackEvent('nearby_reminder_throttled', {
      category,
      source: opportunity.source ?? 'manual_test',
      result: 'place_throttled',
    });
    return result('throttled');
  }

  const rawTaskTitle = getTaskText(candidate.task);
  const taskTitle = rawTaskTitle ? safeTaskTitle(candidate.task) : 'DROME reminder';
  const placeLabel = nearbyPlaceLabel(opportunity);
  const actionability = candidate.actionability ?? getTaskActionability(candidate.task ?? {});
  const title = actionability.isActionable ? taskTitle : rawTaskTitle ? taskTitle : 'DROME reminder';
  const body = actionability.isActionable
    ? rawTaskTitle
      ? `You're near ${placeLabel}. This is possible now.`
      : 'Something nearby may be possible now.'
    : actionability.prompt ?? 'Open DROME and choose one small next action.';
  const sendResult = await scheduleLocalNotification({
    title,
    body,
    trigger: null,
    data: {
      type: 'nearby_reminder',
      category,
      task_id: candidate.taskId,
      itemId: candidate.taskId,
      itemType: 'task',
      source: 'nearby',
      itemSource: candidate.task?.source ?? candidate.task?.data?.source ?? null,
      title_snapshot: rawTaskTitle ? taskTitle : null,
      route: '/(app)',
    },
  });

  if (!sendResult.ok) {
    return sendResult.reason === 'permission_denied'
      ? result('permission_needed')
      : sendResult;
  }

  await markNearbyReminderSent(category, {
    taskId: candidate.taskId,
    placeKey: `${category}:${opportunity.placeName ?? opportunity.placeType ?? 'nearby'}`,
  });
  trackEvent('nearby_reminder_sent', {
    category,
    source: opportunity.source ?? 'manual_test',
    result: 'sent',
    actionability: actionability.isActionable ? 'actionable' : 'needs_next_step',
  });
  void trackBehavioralEvent('nearby_reminder_sent', {
    source: opportunity.source ?? 'manual_test',
    metadata: {
      category,
      has_place_name: Boolean(opportunity.placeName),
      distance_bucket: opportunity.distanceMeters == null ? 'unknown' : 'nearby',
    },
  });
  return { ok: true, id: sendResult.id };
}

export async function runNearbyReminderCheck({ tasks = [], opportunity } = {}) {
  const normalizedOpportunity =
    opportunity && normalizeCategory(opportunity.category) ? opportunity : null;
  const category = normalizedOpportunity?.category ?? null;
  const source = normalizedOpportunity?.source ?? 'manual_test';

  trackEvent('nearby_reminder_check_ran', {
    category,
    source,
    result: normalizedOpportunity ? 'started' : 'invalid_opportunity',
  });

  if (!normalizedOpportunity) {
    return result('invalid_opportunity');
  }

  const settings = await getLocationContextSettings();
  if (settings.enabled !== true) {
    return result('disabled');
  }

  const locationPermission = await getLocationPermissionStatus();
  if (!locationPermission.ok || locationPermission.status !== 'granted') {
    return result('permission_needed');
  }

  const notificationPermission = await getNotificationPermissionStatus();
  if (!notificationPermission.ok || notificationPermission.granted !== true) {
    return result('permission_needed');
  }

  const candidate = await chooseBestNearbyReminderCandidate({ tasks, opportunity: normalizedOpportunity });
  if (!candidate) {
    return result('no_match');
  }

  trackEvent('nearby_reminder_candidate_matched', {
    category,
    source,
    result: 'matched',
  });

  return sendNearbyReminderForCandidate({ candidate, opportunity: normalizedOpportunity });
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
