import { Platform } from 'react-native';

import { addSafeBreadcrumb } from '@/services/monitoring/sentry';

let posthogClient = null;
const ANALYTICS_ENABLED_IN_DEV = true;
const PRIVATE_PROPERTY_KEYS = new Set([
  'title',
  'task_title',
  'rhythm_title',
  'description',
  'text',
  'content',
  'body',
  'message',
  'note',
  'notes',
  'brain_dump',
  'brain_dump_text',
  'dump_text',
  'transcript',
  'email',
  'display_name',
  'commitment_text',
  'invite_code',
  'code',
  'latitude',
  'longitude',
  'coordinates',
  'location',
]);

function toSnakeCase(value) {
  return String(value ?? '')
    .trim()
    .replace(/['"]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function safeNumber(value, fallback = null) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function daysBetween(dateValue) {
  if (!dateValue) return null;
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / (24 * 60 * 60 * 1000)));
}

function currentTimeContext() {
  const now = new Date();
  return {
    hour_of_day: now.getHours(),
    day_of_week: now.getDay(),
    platform: Platform.OS,
  };
}

function compactProperties(properties = {}) {
  return Object.fromEntries(
    Object.entries(properties).filter(
      ([key, value]) =>
        value !== undefined &&
        value !== null &&
        !PRIVATE_PROPERTY_KEYS.has(toSnakeCase(key)),
    ),
  );
}

function sanitizeErrorName(errorName) {
  return toSnakeCase(errorName).slice(0, 80) || 'unknown_error';
}

function subscriptionPlan(profile) {
  if (
    profile?.subscription === 'premium' ||
    profile?.plan === 'premium' ||
    profile?.is_premium === true
  ) {
    return 'premium';
  }
  return 'free';
}

function itemSource(item) {
  if (item?.type === 'rhythm_instance') return 'rhythm';
  return item?.source ?? 'task';
}

function baseTaskProperties(task = {}) {
  return compactProperties({
    difficulty_level: safeNumber(task.difficulty),
    importance: task.importance,
    category: task.category,
    source: itemSource(task),
    has_due_date: Boolean(task.due_date),
    has_due_time: Boolean(task.due_time),
    has_estimated_minutes: Boolean(task.estimated_minutes),
    preferred_time: task.preferred_time,
  });
}

function completionRate(completed, total) {
  const done = safeNumber(completed, 0) ?? 0;
  const count = safeNumber(total, 0) ?? 0;
  return count > 0 ? Math.round((done / count) * 100) / 100 : 0;
}

export function setAnalyticsClient(client) {
  posthogClient = client ?? null;
}

export function trackEvent(eventName, properties = {}) {
  const safeEventName = toSnakeCase(eventName);
  if (!safeEventName) {
    return;
  }

  const payload = compactProperties({
    ...properties,
    platform: properties.platform ?? Platform.OS,
  });

  if (__DEV__) {
    if (__DEV__) console.log('[analytics]', safeEventName, payload);
    if (!ANALYTICS_ENABLED_IN_DEV) {
      return;
    }
  }

  try {
    addSafeBreadcrumb(safeEventName, payload);
    if (__DEV__ && !posthogClient) {
      if (__DEV__) console.log('[analytics] PostHog client unavailable for', safeEventName);
    }
    posthogClient?.capture?.(safeEventName, payload);
  } catch {
    // Analytics must never interrupt app behavior.
  }
}

export function trackScreen(screenName, properties = {}) {
  trackEvent(`${toSnakeCase(screenName)}_viewed`, properties);
}

export function trackFeatureOpened(featureName, properties = {}) {
  trackEvent(`${toSnakeCase(featureName)}_opened`, properties);
}

export function trackFeatureAction(featureName, actionName, properties = {}) {
  trackEvent(`${toSnakeCase(featureName)}_${toSnakeCase(actionName)}`, properties);
}

export function trackFeatureCompleted(featureName, properties = {}) {
  trackEvent(`${toSnakeCase(featureName)}_completed`, properties);
}

export function trackFeatureAbandoned(featureName, properties = {}) {
  trackEvent(`${toSnakeCase(featureName)}_abandoned`, properties);
}

export function trackErrorSafe(errorName, properties = {}) {
  trackEvent('error_occurred', {
    ...properties,
    error_name: sanitizeErrorName(errorName),
  });
}

export function identifyUser(user, profile = null) {
  if (!user?.id) return;

  const properties = compactProperties({
    subscription_plan: subscriptionPlan(profile),
    country_code: profile?.country_code,
    platform: Platform.OS,
    days_since_install: daysBetween(profile?.installed_at ?? profile?.created_at ?? user.created_at),
    account_age_days: daysBetween(user.created_at ?? profile?.created_at),
  });

  if (__DEV__) {
    if (__DEV__) console.log('[analytics] identify', user.id, properties);
    if (!ANALYTICS_ENABLED_IN_DEV) {
      return;
    }
  }

  try {
    posthogClient?.identify?.(user.id, properties);
  } catch {
    // Analytics must never interrupt app behavior.
  }
}

export function resetAnalytics() {
  if (__DEV__) {
    if (__DEV__) console.log('[analytics] reset');
    if (!ANALYTICS_ENABLED_IN_DEV) {
      return;
    }
  }

  try {
    posthogClient?.reset?.();
  } catch {
    // Analytics must never interrupt app behavior.
  }
}

export function trackSessionStarted(_userId, entryType = 'fresh', context = {}) {
  trackEvent('session_started', {
    entry_type: entryType,
    ...currentTimeContext(),
    tasks_in_queue: safeNumber(context.tasks_in_queue ?? context.queue_count, 0),
  });
}

export function trackTaskCreated(_userId, task = {}) {
  trackEvent('task_created', baseTaskProperties(task));
}

export function trackTaskCompleted(_userId, task = {}, session = {}) {
  trackEvent('task_completed', {
    ...baseTaskProperties(task),
    time_to_complete_minutes: safeNumber(session.time_to_complete_minutes),
    was_broken_down: Boolean(session.was_broken_down),
    skip_count: safeNumber(task.skip_count, 0),
  });
}

export function trackTaskSkipped(_userId, task = {}, session = {}) {
  trackEvent('task_skipped', {
    difficulty_level: safeNumber(task.difficulty),
    skip_count: safeNumber(task.skip_count, 0),
    momentum_at_skip: safeNumber(session.momentum_at_skip ?? session.momentum),
    category: task.category,
    source: itemSource(task),
    has_due_date: Boolean(task.due_date),
    has_due_time: Boolean(task.due_time),
    has_estimated_minutes: Boolean(task.estimated_minutes),
    preferred_time: task.preferred_time,
  });
}

export function trackBreakdownTriggered(_userId, task = {}, reason = {}) {
  const triggerReason = typeof reason === 'string' ? reason : reason?.trigger_reason;
  trackEvent('task_broken_down', {
    task_difficulty: safeNumber(task.difficulty),
    trigger_reason: triggerReason ?? 'manual',
    momentum_at_trigger: safeNumber(reason?.momentum_at_trigger ?? reason?.momentum),
    was_auto_triggered: Boolean(reason?.was_auto_triggered),
    source: reason?.source ?? 'unknown',
  });
}

export function trackBreakdownCompleted(_userId, stepsCompleted, stepsTotal, momentumAfter) {
  trackEvent('breakdown_completed', {
    steps_completed: safeNumber(stepsCompleted, 0),
    steps_total: safeNumber(stepsTotal, 0),
    completion_rate: completionRate(stepsCompleted, stepsTotal),
    momentum_after: safeNumber(momentumAfter),
  });
}

export function trackBreakdownAbandoned(_userId, stepsCompleted, stepsTotal) {
  trackEvent('breakdown_abandoned', {
    steps_completed: safeNumber(stepsCompleted, 0),
    steps_total: safeNumber(stepsTotal, 0),
    completion_rate: completionRate(stepsCompleted, stepsTotal),
  });
}

export function trackPremiumScreenViewed(_userId, triggerReason = 'unknown') {
  trackEvent('premium_screen_viewed', { trigger_reason: triggerReason });
}

export function trackSubscribed(_userId, plan, price, country) {
  trackEvent('subscribed', { plan, price, country });
}

export function trackFreeCapHit(_userId, hourOfDay, requestType) {
  trackEvent('free_cap_hit', {
    hour_of_day: safeNumber(hourOfDay),
    request_type: requestType,
  });
}

export function trackNotificationSent(_userId, taskId, hour, reason) {
  trackEvent('notification_sent', {
    hour: safeNumber(hour),
    reason,
    has_task: Boolean(taskId),
  });
}

export function trackNotificationTapped(_userId, taskId, hoursSinceSent) {
  trackEvent('notification_tapped', {
    hours_since_sent: safeNumber(hoursSinceSent),
    has_task: Boolean(taskId),
  });
}

export function trackReentryShown(_userId, daysSinceLastActive) {
  const days = safeNumber(daysSinceLastActive, 0) ?? 0;
  const bucket =
    days <= 1 ? '1_day' : days <= 3 ? '2_3_days' : days <= 7 ? '4_7_days' : '8_plus_days';
  trackEvent('reentry_shown', {
    days_since_last_active: days,
    days_since_last_active_bucket: bucket,
  });
}

export function trackBrainDumpSubmitted(_userId, taskCount, usedVoice = false, usedAi = false) {
  trackEvent('brain_dump_submitted', {
    task_count: safeNumber(taskCount, 0),
    used_voice: Boolean(usedVoice),
    used_ai: Boolean(usedAi),
  });
}

export function trackRhythmCreated(_userId, rhythm = {}) {
  trackEvent('rhythm_created', {
    frequency: rhythm.frequency,
    scheduling_style: rhythm.scheduling_style,
    preferred_time: rhythm.preferred_time,
    has_scheduled_time: Boolean(rhythm.scheduled_time),
    has_estimated_minutes: Boolean(rhythm.estimated_minutes),
  });
}

export function trackRhythmCompleted(_userId, rhythm = {}, context = {}) {
  trackEvent('rhythm_completed', {
    frequency: rhythm.frequency,
    streak: safeNumber(rhythm.current_streak ?? rhythm.streak),
    timing_state: context.timing_state,
    was_due: Boolean(context.was_due),
    was_overdue: Boolean(context.was_overdue),
  });
}

export function trackRhythmSkipped(_userId, rhythm = {}, context = {}) {
  trackEvent('rhythm_skipped', {
    frequency: rhythm.frequency,
    timing_state: context.timing_state,
    streak: safeNumber(rhythm.current_streak ?? rhythm.streak),
  });
}

export function trackHomeOpened(_userId, context = {}) {
  trackEvent('home_opened', {
    has_active_item: Boolean(context.has_active_item),
    active_item_type: context.active_item_type ?? null,
    queue_count: safeNumber(context.queue_count, 0),
  });
}

export function trackQueueOpened(_userId, queueCount) {
  trackEvent('queue_opened', {
    queue_count: safeNumber(queueCount, 0),
  });
}

export function trackSmartSelectionShown(_userId, item = {}, reason) {
  trackEvent('smart_selection_shown', {
    item_type: item.type ?? item.source,
    reason,
    timing_state: item.timing_state,
  });
}
