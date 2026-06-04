import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';

import { supabase } from '@/utils/supabase';
import { addToCacheWriteQueue } from '@/utils/sync';
import { getTemplateSteps } from '@/utils/templates';
import { trackEvent } from '@/utils/analytics';
import { getBreakdownWithClaude } from '@/utils/aiClient';
import {
  createOfflineBreakdown,
  getAiUnavailableBreakdownMessage,
  getOfflineBreakdownMessage,
} from '@/utils/offlineFallbacks';

export const BREAKDOWN_PROMPT_VERSION = 'execution_v2';
export const BREAKDOWN_VARIANTS = {
  default: 'default',
  smaller: 'smaller',
  alternate: 'alternate',
};

const FILLER_PHRASES = [
  'i need to',
  'i have to',
  'remember to',
  'need to',
  'have to',
  'gotta',
];

export const CLAUDE_BREAKDOWN_PROMPT_TEMPLATE = `You are a behavioral execution assistant helping someone start a task they have been avoiding.

User behavioral context:

* Peak productive hours: [peak_hours]
* Most skipped task category: [most_skipped_category] ([skip_rate]% skip rate)
* Preferred breakdown step count: [preferred_step_count]
* Current momentum: [momentum]/100
* Times this task has been skipped: [skip_count]
* Current time: [current_hour]:00

The user needs to start this task: """[task_title]"""

Break it into [step_count] steps. Rules:

* First step must take under 2 minutes and require zero mental effort
* Each step must be a single physical action
* Steps should gradually increase in effort
* Never use motivational language
* Be specific to this exact task

Return ONLY a JSON array of strings. No explanation, no markdown.`;

export function normalizeTitle(title) {
  let normalized = String(title ?? '').toLowerCase().trim();

  for (const phrase of FILLER_PHRASES) {
    normalized = normalized.replace(new RegExp(`\\b${phrase}\\b`, 'g'), ' ');
  }

  return normalized
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function similarityScore(str1, str2) {
  const words1 = new Set(normalizeTitle(str1).split(' ').filter(Boolean));
  const words2 = new Set(normalizeTitle(str2).split(' ').filter(Boolean));

  if (words1.size === 0 || words2.size === 0) {
    return 0;
  }

  let overlap = 0;
  words1.forEach((word) => {
    if (words2.has(word)) {
      overlap += 1;
    }
  });

  return overlap / Math.max(words1.size, words2.size);
}

export function getTaskFamily(taskTitle, category = null) {
  const title = normalizeTitle(taskTitle);
  const categoryText = String(category ?? '').toLowerCase();
  const haystack = `${title} ${categoryText}`;

  if (/\b(call|phone|ring)\b/.test(haystack)) {
    if (/\b(dentist|doctor|clinic|hospital|therapist|pharmacy|health)\b/.test(haystack)) {
      return 'call_health_provider';
    }
    if (/\b(appointment|book|schedule|reservation)\b/.test(haystack)) {
      return 'call_appointment';
    }
    return 'communication_call';
  }

  if (/\b(email|message|text|reply|respond|dm|send)\b/.test(haystack)) {
    if (/\b(lecturer|professor|teacher|class|school|university|assignment)\b/.test(haystack)) {
      return 'send_academic_message';
    }
    if (/\b(debt|money|rent|sorry|apolog|serious|private|sensitive)\b/.test(haystack)) {
      return 'send_sensitive_message';
    }
    return 'send_message';
  }

  if (/\b(write|essay|report|document|draft|proposal|application|article|blog)\b/.test(haystack)) {
    return 'writing_task';
  }

  if (/\b(study|read|review|revise|learn|research|exam|chapter|notes)\b/.test(haystack)) {
    return 'study_task';
  }

  if (/\b(clean|tidy|organize|laundry|dishes|room)\b/.test(haystack)) {
    return 'cleaning_task';
  }

  if (/\b(pizza|cook|meal|food|breakfast|lunch|dinner|bake)\b/.test(haystack)) {
    return 'food_prep_start';
  }

  if (/\b(workout|gym|run|exercise|walk|jog|train|stretch)\b/.test(haystack)) {
    return 'exercise_start';
  }

  if (/\b(buy|pick up|get|collect|drop off|store|shop|errand)\b/.test(haystack)) {
    return 'errand_task';
  }

  if (['focus', 'routine', 'learning', 'health', 'personal'].includes(categoryText)) {
    return `${categoryText}_task`;
  }

  return 'generic_task';
}

function bucketMomentum(value) {
  const momentum = Number(value ?? 50);
  if (momentum < 25) return 'low';
  if (momentum < 50) return 'building';
  if (momentum < 75) return 'steady';
  return 'strong';
}

function bucketSkips(value) {
  const skips = Number(value ?? 0);
  if (skips <= 0) return 'none';
  if (skips <= 1) return 'low';
  if (skips <= 3) return 'medium';
  return 'high';
}

function bucketCategory(category) {
  const normalized = String(category ?? '').toLowerCase();
  if (
    ['focus', 'routine', 'learning', 'health', 'personal', 'communication', 'errand'].includes(
      normalized,
    )
  ) {
    return normalized;
  }
  return 'generic';
}

function bucketPreferredStepCount(value) {
  const count = Number(value ?? 5);
  if (count <= 3) return 'short';
  if (count <= 5) return 'medium';
  return 'detailed';
}

export function getBreakdownContextBucket(task = {}, userProfile = {}) {
  const skips = Number(task?.skip_count ?? 0);
  const mostSkippedCategory = String(userProfile?.most_skipped_category ?? '').toLowerCase();
  const category = bucketCategory(task?.category);
  const repeatedAvoidance =
    skips >= 4 || (mostSkippedCategory && mostSkippedCategory === category);

  return {
    momentum_bucket: bucketMomentum(userProfile?.momentum ?? userProfile?.momentum_avg),
    skip_bucket: bucketSkips(skips),
    category_bucket: category,
    avoidance_bucket: repeatedAvoidance
      ? 'chronic_avoidance'
      : skips >= 2
        ? 'repeated_skip'
        : 'low_avoidance',
    preferred_step_count_bucket: bucketPreferredStepCount(userProfile?.preferred_step_count),
  };
}

function getDeviceCacheKey(title, options = {}) {
  const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
  const taskFamily = options.taskFamily ?? getTaskFamily(title);
  const contextKey = JSON.stringify(options.contextBucket ?? {});
  const userKey = options.userId ? `user_${options.userId}` : 'device';
  return `breakdown_${BREAKDOWN_PROMPT_VERSION}_${userKey}_${variantType}_${taskFamily}_${normalizeTitle(title)}_${normalizeTitle(contextKey)}`;
}

function attachBreakdownMetadata(steps, metadata = {}) {
  const next = [...steps];
  Object.defineProperty(next, 'breakdownMeta', {
    value: metadata,
    enumerable: false,
  });
  if (metadata.fallbackMessage) {
    Object.defineProperty(next, 'fallbackMessage', {
      value: metadata.fallbackMessage,
      enumerable: false,
    });
  }
  return next;
}

function templateBreakdown(task, metadata = {}) {
  return attachBreakdownMetadata([...getTemplateSteps(task)], {
    source: 'template',
    cacheScope: 'none',
    promptVersion: BREAKDOWN_PROMPT_VERSION,
    variantType: metadata.variantType ?? BREAKDOWN_VARIANTS.default,
    taskFamily: metadata.taskFamily ?? getTaskFamily(task?.title, task?.category),
    contextBucket: metadata.contextBucket ?? getBreakdownContextBucket(task, {}),
    ...metadata,
  });
}

function offlineStarterBreakdown(task, metadata = {}) {
  return attachBreakdownMetadata(createOfflineBreakdown(task), {
    source: 'offline_template',
    cacheScope: 'none',
    promptVersion: BREAKDOWN_PROMPT_VERSION,
    variantType: metadata.variantType ?? BREAKDOWN_VARIANTS.default,
    taskFamily: metadata.taskFamily ?? getTaskFamily(task?.title, task?.category),
    contextBucket: metadata.contextBucket ?? getBreakdownContextBucket(task, {}),
    ...metadata,
  });
}

function validateSteps(value) {
  if (!Array.isArray(value)) {
    return null;
  }

  const steps = value
    .map((step) => String(step ?? '').trim())
    .filter(Boolean);

  return steps.length > 0 ? steps : null;
}

function isPoorVariant(entry) {
  return Number(entry?.not_helpful_count ?? 0) > 0 || Number(entry?.needs_smaller_count ?? 0) > 1;
}

function normalizeExcludedIds(ids = []) {
  return new Set((Array.isArray(ids) ? ids : []).filter(Boolean).map(String));
}

function scoreCacheEntry(entry, scope = 'generic') {
  const recency = entry?.last_used_at || entry?.updated_at || entry?.created_at
    ? Math.max(0, 1 - (Date.now() - new Date(entry.last_used_at || entry.updated_at || entry.created_at).getTime()) / 1000 / 60 / 60 / 24 / 30)
    : 0;
  const scopeBoost = scope === 'user' ? 6 : scope === 'shared_behavioral' ? 3 : scope === 'local' ? 5 : 0;
  return (
    Number(entry?.quality_score ?? 0) +
    Number(entry?.completed_after_shown_count ?? 0) * 3 +
    Number(entry?.used_count ?? entry?.times_served ?? 0) * 0.5 -
    Number(entry?.not_helpful_count ?? 0) * 2 -
    Number(entry?.needs_smaller_count ?? 0) -
    Number(entry?.skipped_after_shown_count ?? 0) +
    recency +
    scopeBoost
  );
}

function createCacheMetadata({ entry = {}, scope, task, variantType, taskFamily, contextBucket }) {
  return {
    id: entry.id ?? null,
    source: 'supabase_cache',
    cacheScope: scope,
    promptVersion: BREAKDOWN_PROMPT_VERSION,
    variantType,
    taskFamily,
    contextBucket,
    taskId: task?.id ?? null,
  };
}

async function incrementSupabaseCacheShown(entry) {
  if (!entry?.id) {
    return;
  }

  try {
    await supabase
      .from('breakdown_cache')
      .update({
        shown_count: Number(entry.shown_count ?? 0) + 1,
        used_count: Number(entry.used_count ?? entry.times_served ?? 0) + 1,
        last_used_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', entry.id);
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] shown count update skipped:', error?.message ?? error);
    }
  }
}

async function getFromDeviceCache(title, options = {}) {
  try {
    if (options.forceRegenerate) {
      return null;
    }

    const key = getDeviceCacheKey(title, options);
    const raw = await AsyncStorage.getItem(key);
    if (!raw) {
      return null;
    }

    const cached = JSON.parse(raw);
    if (
      cached?.prompt_version !== BREAKDOWN_PROMPT_VERSION ||
      cached?.variant_type !== (options.variantType ?? BREAKDOWN_VARIANTS.default) ||
      (cached?.id && normalizeExcludedIds(options.excludeVariantIds).has(String(cached.id))) ||
      isPoorVariant(cached)
    ) {
      return null;
    }
    const steps = validateSteps(cached?.steps);
    if (!steps) {
      return null;
    }

    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        ...cached,
        steps,
        used_count: (cached?.used_count ?? cached?.times_served ?? 0) + 1,
        shown_count: (cached?.shown_count ?? 0) + 1,
        last_served_at: new Date().toISOString(),
        last_used_at: new Date().toISOString(),
      }),
    );

    return attachBreakdownMetadata(steps, {
      id: cached?.id ?? null,
      source: 'device_cache',
      cacheScope: cached?.cache_scope ?? 'device',
      promptVersion: BREAKDOWN_PROMPT_VERSION,
      variantType: options.variantType ?? BREAKDOWN_VARIANTS.default,
      taskFamily: options.taskFamily,
      contextBucket: options.contextBucket,
    });
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] device cache read skipped:', error?.message ?? error);
    }
    return null;
  }
}

async function saveToDeviceCache(title, steps, options = {}) {
  try {
    const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
    const taskFamily = options.taskFamily ?? getTaskFamily(title, options.category);
    const contextBucket = options.contextBucket ?? {};
    await AsyncStorage.setItem(
      getDeviceCacheKey(title, { variantType, taskFamily, contextBucket, userId: options.userId }),
      JSON.stringify({
        id: options.id ?? null,
        title,
        task_title_normalized: normalizeTitle(title),
        task_family: taskFamily,
        category: options.category ?? null,
        context_bucket: contextBucket,
        prompt_version: BREAKDOWN_PROMPT_VERSION,
        variant_type: variantType,
        steps,
        cache_scope: options.cacheScope ?? options.scope ?? 'device',
        source: options.source ?? 'ai',
        used_count: 0,
        shown_count: 0,
        quality_score: 0,
        updated_at: new Date().toISOString(),
      }),
    );
    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] device cache write skipped:', error?.message ?? error);
    }
    return false;
  }
}

function contextSimilarity(a = {}, b = {}) {
  const keys = [
    'momentum_bucket',
    'skip_bucket',
    'category_bucket',
    'avoidance_bucket',
    'preferred_step_count_bucket',
  ];
  const matches = keys.filter((key) => a?.[key] && b?.[key] && a[key] === b[key]).length;
  return matches / keys.length;
}

async function getSupabaseCache(title, options = {}) {
  if (options.forceRegenerate) {
    return null;
  }

  const normalizedTitle = normalizeTitle(title);
  const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
  const taskFamily = options.taskFamily ?? getTaskFamily(title, options.category);
  const contextBucket = options.contextBucket ?? {};
  const userId = options.userId ?? null;
  const excludedIds = normalizeExcludedIds(options.excludeVariantIds);

  try {
    const selectColumns = [
      'id',
      'user_id',
      'scope',
      'task_title_normalized',
      'task_family',
      'category',
      'context_bucket',
      'prompt_version',
      'variant_type',
      'steps',
      'micro_steps',
      'used_count',
      'shown_count',
      'completed_after_shown_count',
      'not_helpful_count',
      'needs_smaller_count',
      'skipped_after_shown_count',
      'quality_score',
      'last_used_at',
      'updated_at',
      'created_at',
    ].join(', ');

    const { data, error } = await supabase
      .from('breakdown_cache')
      .select(selectColumns)
      .eq('prompt_version', BREAKDOWN_PROMPT_VERSION)
      .eq('variant_type', variantType)
      .eq('task_family', taskFamily)
      .limit(80);

    if (error) {
      throw error;
    }

    const matches = (data ?? [])
      .map((entry) => ({
        entry,
        steps: validateSteps(entry.steps) ?? validateSteps(entry.micro_steps),
        scope: entry.scope ?? 'generic',
        titleScore: entry.task_title_normalized
          ? similarityScore(normalizedTitle, entry.task_title_normalized)
          : 0,
        contextScore: contextSimilarity(contextBucket, entry.context_bucket ?? {}),
      }))
      .filter(({ entry, steps, scope, titleScore, contextScore }) => {
        if (!steps || isPoorVariant(entry)) return false;
        if (entry.id && excludedIds.has(String(entry.id))) return false;
        if (scope === 'user') return userId && entry.user_id === userId && titleScore > 0.7;
        if (scope === 'shared_behavioral') return contextScore >= 0.6;
        if (scope === 'generic') return variantType === BREAKDOWN_VARIANTS.default;
        return false;
      })
      .sort((a, b) => {
        const scoreA = scoreCacheEntry(a.entry, a.scope) + a.titleScore + a.contextScore;
        const scoreB = scoreCacheEntry(b.entry, b.scope) + b.titleScore + b.contextScore;
        return scoreB - scoreA;
      });

    const match = matches[0];
    if (!match) return null;

    if (__DEV__) {
      console.log('[breakdown] cache hit', {
        variant_type: variantType,
        cache_scope: match.scope,
        excluded_variant_count: excludedIds.size,
        returned_variant_id: match.entry?.id ?? null,
        generated_new: false,
      });
    }

    void incrementSupabaseCacheShown(match.entry);

    return attachBreakdownMetadata(match.steps, createCacheMetadata({
      entry: match.entry,
      scope: match.scope,
      task: options.task,
      variantType,
      taskFamily,
      contextBucket,
    }));
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] supabase cache read skipped:', error?.message ?? error);
    }
    return null;
  }
}

export async function queueCacheWrite(entry) {
  return addToCacheWriteQueue(entry);
}

export async function saveToBothCaches(title, steps, options = {}) {
  const validSteps = validateSteps(steps);
  if (!validSteps) {
    return { ok: false, reason: 'invalid_steps' };
  }

  const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
  const taskFamily = options.taskFamily ?? getTaskFamily(title, options.category);
  const contextBucket = options.contextBucket ?? {};
  const savedDevice = await saveToDeviceCache(title, validSteps, {
    ...options,
    variantType,
    taskFamily,
    contextBucket,
    cacheScope: 'device',
  });
  void queueCacheWrite({
    user_id: options.userId ?? null,
    scope: options.scope ?? 'user',
    task_title_normalized: normalizeTitle(title),
    task_family: taskFamily,
    category: options.category ?? null,
    context_bucket: contextBucket,
    prompt_version: BREAKDOWN_PROMPT_VERSION,
    variant_type: variantType,
    micro_steps: validSteps,
    steps: validSteps,
    source: options.source ?? 'ai',
    shown_count: 1,
    used_count: 1,
  });
  trackEvent('breakdown_cache_saved', {
    source: options.source ?? 'ai',
    cache_scope: options.scope ?? 'user',
    task_family: taskFamily,
    saved_device: Boolean(savedDevice),
    saved_supabase_queue: true,
  });
  return { ok: true, savedDevice: Boolean(savedDevice), queuedSupabase: true };
}

export async function recordBreakdownFeedback(metadata = {}, feedbackType) {
  const variantId = metadata?.id;
  const taskFamily = metadata?.taskFamily ?? 'generic_task';
  const variantType = metadata?.variantType ?? BREAKDOWN_VARIANTS.default;

  trackEvent('breakdown_variant_feedback', {
    feedback_type: feedbackType,
    variant_type: variantType,
    task_family: taskFamily,
    prompt_version: BREAKDOWN_PROMPT_VERSION,
  });

  if (!variantId) {
    return;
  }

  try {
    const countField =
      feedbackType === 'make_smaller'
        ? 'needs_smaller_count'
        : feedbackType === 'try_another_way'
          ? 'not_helpful_count'
          : feedbackType === 'completed_after_shown'
            ? 'completed_after_shown_count'
            : feedbackType === 'skipped_after_shown'
              ? 'skipped_after_shown_count'
              : null;

    if (!countField) {
      return;
    }

    const { data, error } = await supabase
      .from('breakdown_cache')
      .select(`${countField}, used_count, quality_score`)
      .eq('id', variantId)
      .maybeSingle();

    if (error || !data) {
      if (error) throw error;
      return;
    }

    const nextCount = Number(data[countField] ?? 0) + 1;
    const qualityDelta =
      feedbackType === 'completed_after_shown'
        ? 3
        : feedbackType === 'make_smaller'
          ? -1
          : feedbackType === 'try_another_way'
            ? -2
            : -1;

    await supabase
      .from('breakdown_cache')
      .update({
        [countField]: nextCount,
        quality_score: Number(data.quality_score ?? 0) + qualityDelta,
        updated_at: new Date().toISOString(),
      })
      .eq('id', variantId);
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] feedback write skipped:', error?.message ?? error);
    }
  }
}

function getMostSkippedCategory(userProfile) {
  const rates = userProfile?.category_skip_rates;
  if (!rates || typeof rates !== 'object') {
    return {
      most_skipped_category: userProfile?.most_skipped_category ?? null,
      skip_rate: userProfile?.skip_rate ?? 0,
    };
  }

  const [category, rate] =
    Object.entries(rates).sort(([, a], [, b]) => Number(b) - Number(a))[0] ?? [];

  return {
    most_skipped_category: category ?? null,
    skip_rate: Number(rate) || 0,
  };
}

async function getPremiumBreakdown(task, userProfile, options = {}) {
  const skipContext = getMostSkippedCategory(userProfile);
  const isPremium = true;
  const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
  const taskFamily = options.taskFamily ?? getTaskFamily(task?.title, task?.category);
  const contextBucket = options.contextBucket ?? getBreakdownContextBucket(task, userProfile);

  trackEvent('ai_breakdown_started', {
    provider: 'anthropic',
    premium: true,
    category: task?.category,
    difficulty: task?.difficulty,
    prompt_version: BREAKDOWN_PROMPT_VERSION,
    variant_type: variantType,
    task_family: taskFamily,
  });

  const result = await getBreakdownWithClaude(
    task,
    {
      ...userProfile,
      most_skipped_category: skipContext.most_skipped_category,
      skip_rate: skipContext.skip_rate,
      preferred_step_count: userProfile?.preferred_step_count ?? 5,
      momentum: userProfile?.momentum ?? userProfile?.momentum_avg ?? 50,
    },
    {
      isPremium,
      userId: userProfile?.id ?? userProfile?.user_id,
      variantType,
      previousSteps: options.previousSteps,
      currentVariantId: options.currentVariantId,
      excludeVariantIds: options.excludeVariantIds,
      promptVersion: BREAKDOWN_PROMPT_VERSION,
      forceRegenerate: options.forceRegenerate,
      taskFamily,
      contextBucket,
    },
  );

  if (!result.ok) {
    trackEvent('ai_breakdown_failed', {
      provider: 'anthropic',
      reason_type: result.reasonType ?? 'ai_unavailable',
      fallback_used: true,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    const failure = new Error(result.reasonType ?? 'ai_unavailable');
    failure.reasonType = result.reasonType ?? 'ai_unavailable';
    throw failure;
  }

  const steps = validateSteps(result.steps);
  if (!steps) {
    trackEvent('ai_breakdown_failed', {
      provider: 'anthropic',
      reason_type: 'invalid_steps',
      fallback_used: true,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    return null;
  }

  trackEvent('ai_breakdown_completed', {
    provider: 'anthropic',
    step_count: steps.length,
    fallback_used: false,
    category: task?.category,
    difficulty: task?.difficulty,
    prompt_version: BREAKDOWN_PROMPT_VERSION,
    variant_type: variantType,
    task_family: taskFamily,
  });

  return attachBreakdownMetadata(steps, {
    id: result.variant_id ?? null,
    source: 'ai',
    cacheScope: 'none',
    promptVersion: BREAKDOWN_PROMPT_VERSION,
    variantType,
    taskFamily,
    contextBucket,
    taskId: task?.id ?? null,
  });
}

export async function getBreakdown(
  task,
  userProfile = null,
  isPremium = false,
  isOnline = false,
  options = {},
) {
  const title = task?.title ?? '';
  const normalizedTitle = normalizeTitle(title);
  const variantType = options.variantType ?? BREAKDOWN_VARIANTS.default;
  const taskFamily = getTaskFamily(title, task?.category);
  const contextBucket = getBreakdownContextBucket(task, userProfile ?? {});
  const userId = userProfile?.id ?? userProfile?.user_id ?? options.userId ?? null;
  const excludeVariantIds = [
    ...(Array.isArray(options.excludeVariantIds) ? options.excludeVariantIds : []),
    options.currentVariantId,
  ].filter(Boolean);
  const forceRegenerate = Boolean(options.forceRegenerate);

  if (!normalizedTitle) {
    return templateBreakdown(task, { variantType, taskFamily, contextBucket });
  }

  trackEvent('breakdown_variant_requested', {
    variant_type: variantType,
    source_attempted: 'cache',
    task_family: taskFamily,
    context_bucket_safe: contextBucket,
    premium: Boolean(isPremium),
    prompt_version: BREAKDOWN_PROMPT_VERSION,
  });

  const deviceSteps = await getFromDeviceCache(title, {
    variantType,
    taskFamily,
    contextBucket,
    userId,
    excludeVariantIds,
    forceRegenerate,
  });
  if (deviceSteps) {
    if (__DEV__) {
      console.log('[breakdown] cache selected', {
        variant_type: variantType,
        cache_scope: deviceSteps.breakdownMeta?.cacheScope ?? 'device',
        cache_hit: true,
        excluded_variant_count: excludeVariantIds.length,
        returned_variant_id: deviceSteps.breakdownMeta?.id ?? null,
        generated_new: false,
      });
    }
    trackEvent('breakdown_cache_hit', {
      source: 'device_cache',
      cache_scope: deviceSteps.breakdownMeta?.cacheScope ?? 'device',
      task_family: taskFamily,
    });
    trackEvent('breakdown_variant_shown', {
      variant_type: variantType,
      source: 'device_cache',
      cache_scope: deviceSteps.breakdownMeta?.cacheScope ?? 'device',
      task_family: taskFamily,
      step_count: deviceSteps.length,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    return deviceSteps;
  }

  const supabaseSteps = isOnline
    ? await getSupabaseCache(title, {
        variantType,
        taskFamily,
        contextBucket,
        userId,
        category: task?.category,
        task,
        excludeVariantIds,
        forceRegenerate,
      })
    : null;
  if (supabaseSteps) {
    const cacheScope = supabaseSteps.breakdownMeta?.cacheScope ?? 'generic';
    await saveToDeviceCache(title, supabaseSteps, {
      id: supabaseSteps.breakdownMeta?.id,
      variantType,
      taskFamily,
      contextBucket,
      userId,
      category: task?.category,
      source: 'supabase_cache',
      cacheScope,
    });
    trackEvent('breakdown_cache_hit', {
      source: 'supabase_cache',
      cache_scope: cacheScope,
      task_family: taskFamily,
    });
    trackEvent('breakdown_cache_saved', {
      source: 'supabase_cache',
      cache_scope: 'device',
      task_family: taskFamily,
      saved_device: true,
      saved_supabase_queue: false,
    });
    trackEvent('breakdown_variant_shown', {
      variant_type: variantType,
      source: 'supabase_cache',
      cache_scope: cacheScope,
      task_family: taskFamily,
      step_count: supabaseSteps.length,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    return supabaseSteps;
  }

  trackEvent('breakdown_cache_miss', {
    source: isOnline ? 'supabase_cache' : 'device_cache',
    cache_scope: 'none',
    task_family: taskFamily,
  });

  if (!isOnline) {
    const fallback = offlineStarterBreakdown(task, {
      variantType,
      taskFamily,
      contextBucket,
      taskId: task?.id ?? null,
      fallbackMessage: isPremium ? getOfflineBreakdownMessage({ premium: true }) : null,
    });
    trackEvent('offline_breakdown_fallback_used', {
      premium: Boolean(isPremium),
      fallback_type: 'breakdown',
    });
    trackEvent('ai_fallback_used', {
      premium: Boolean(isPremium),
      fallback_type: 'breakdown',
    });
    trackEvent('breakdown_variant_shown', {
      variant_type: variantType,
      source: 'offline_template',
      cache_scope: 'none',
      task_family: taskFamily,
      step_count: fallback.length,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    return fallback;
  }

  if (!isPremium || !isOnline) {
    const fallback = templateBreakdown(task, { variantType, taskFamily, contextBucket });
    trackEvent('breakdown_variant_shown', {
      variant_type: variantType,
      source: 'template',
      cache_scope: 'none',
      task_family: taskFamily,
      step_count: fallback.length,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    return fallback;
  }

  let aiFailureReason = null;
  try {
    trackEvent('breakdown_variant_requested', {
      variant_type: variantType,
      source_attempted: 'ai',
      task_family: taskFamily,
      context_bucket_safe: contextBucket,
      premium: true,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    const aiSteps = await getPremiumBreakdown(task, userProfile, {
      variantType,
      taskFamily,
      contextBucket,
      previousSteps: options.previousSteps,
      currentVariantId: options.currentVariantId,
      excludeVariantIds,
      forceRegenerate,
    });
    if (aiSteps) {
      if (__DEV__) {
        console.log('[breakdown] generated new variant', {
          variant_type: variantType,
          cache_scope: 'none',
          cache_hit: false,
          excluded_variant_count: excludeVariantIds.length,
          returned_variant_id: aiSteps.breakdownMeta?.id ?? null,
          generated_new: true,
        });
      }
      await saveToBothCaches(title, aiSteps, {
        userId,
        variantType,
        taskFamily,
        contextBucket,
        category: task?.category,
        source: 'ai',
        scope: 'user',
      });
      trackEvent('breakdown_variant_shown', {
        variant_type: variantType,
        source: 'ai',
        cache_scope: 'none',
        task_family: taskFamily,
        step_count: aiSteps.length,
        prompt_version: BREAKDOWN_PROMPT_VERSION,
      });
      return aiSteps;
    }
  } catch (error) {
    aiFailureReason = error?.reasonType ?? error?.message ?? 'ai_unavailable';
    trackEvent('ai_breakdown_failed', {
      provider: 'anthropic',
      reason_type: aiFailureReason,
      fallback_used: true,
      prompt_version: BREAKDOWN_PROMPT_VERSION,
    });
    if (__DEV__) {
      console.warn('[ai/breakdown] edge function fallback:', error?.message ?? error);
    }
  }

  const fallbackSteps = offlineStarterBreakdown(task, {
    variantType,
    taskFamily,
    contextBucket,
    taskId: task?.id ?? null,
    fallbackMessage:
      aiFailureReason === 'rate_limited'
        ? "You've reached today's AI limit. DROME used a local fallback."
        : ['missing_key', 'missing_api_key', 'setup_error', 'usage_unavailable', 'missing_usage_table'].includes(aiFailureReason)
          ? 'AI setup issue. DROME made a simple starter breakdown.'
        : variantType === BREAKDOWN_VARIANTS.default
        ? getAiUnavailableBreakdownMessage()
        : "I couldn't generate another version right now.",
  });
  trackEvent('ai_fallback_used', {
    premium: true,
    fallback_type: 'breakdown',
  });
  trackEvent('breakdown_variant_shown', {
    variant_type: variantType,
    source: 'offline_template',
    cache_scope: 'none',
    task_family: taskFamily,
    step_count: fallbackSteps.length,
    prompt_version: BREAKDOWN_PROMPT_VERSION,
  });
  return fallbackSteps;
}

export async function prewarmDeviceCache(userId, { limit = 50 } = {}) {
  if (!userId) {
    return { ok: false, reason: 'missing_user', count: 0 };
  }

  try {
    const network = await NetInfo.fetch();
    if (!network.isConnected) {
      return { ok: false, reason: 'offline', count: 0 };
    }

    const { data, error } = await supabase
      .from('breakdown_cache')
      .select('id, scope, task_title_normalized, micro_steps, steps, prompt_version, variant_type, task_family, context_bucket, quality_score, used_count, shown_count')
      .eq('prompt_version', BREAKDOWN_PROMPT_VERSION)
      .eq('variant_type', BREAKDOWN_VARIANTS.default)
      .in('scope', ['generic', 'shared_behavioral'])
      .order('quality_score', { ascending: false })
      .order('used_count', { ascending: false })
      .order('shown_count', { ascending: false })
      .limit(Math.max(1, Math.min(Number(limit) || 50, 100)));

    if (error) {
      throw error;
    }

    const results = await Promise.all(
      (data ?? []).map(async (entry) => {
        const steps = validateSteps(entry.steps) ?? validateSteps(entry.micro_steps);
        if (!steps || !entry.task_title_normalized) return false;

        return saveToDeviceCache(entry.task_title_normalized, steps, {
          id: entry.id ?? null,
          variantType: BREAKDOWN_VARIANTS.default,
          taskFamily: entry.task_family,
          contextBucket: entry.context_bucket,
          userId,
          source: 'supabase_cache',
          cacheScope: entry.scope ?? 'generic',
        });
      }),
    );
    const count = results.filter(Boolean).length;
    trackEvent('breakdown_cache_prewarmed', {
      source: 'supabase_cache',
      cache_scope: 'device',
      prewarm_count: count,
    });
    return { ok: true, reason: null, count };
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] prewarm skipped:', error?.message ?? error);
    }
    return { ok: false, reason: 'prewarm_failed', count: 0 };
  }
}
