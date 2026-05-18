import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';

import { supabase } from '@/utils/supabase';
import { addToCacheWriteQueue } from '@/utils/sync';
import { getTemplateSteps } from '@/utils/templates';

const EDGE_TIMEOUT_MS = 5000;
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

function getDeviceCacheKey(title) {
  return `breakdown_${normalizeTitle(title)}`;
}

function templateBreakdown(task) {
  return getTemplateSteps(task);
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

async function getFromDeviceCache(title) {
  try {
    const key = getDeviceCacheKey(title);
    const raw = await AsyncStorage.getItem(key);
    if (!raw) {
      return null;
    }

    const cached = JSON.parse(raw);
    const steps = validateSteps(cached?.steps);
    if (!steps) {
      return null;
    }

    await AsyncStorage.setItem(
      key,
      JSON.stringify({
        ...cached,
        steps,
        times_served: (cached?.times_served ?? 0) + 1,
        last_served_at: new Date().toISOString(),
      }),
    );

    return steps;
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] device cache read skipped:', error?.message ?? error);
    }
    return null;
  }
}

async function saveToDeviceCache(title, steps) {
  try {
    await AsyncStorage.setItem(
      getDeviceCacheKey(title),
      JSON.stringify({
        title,
        task_title_normalized: normalizeTitle(title),
        steps,
        times_served: 0,
        updated_at: new Date().toISOString(),
      }),
    );
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] device cache write skipped:', error?.message ?? error);
    }
  }
}

async function getSupabaseCache(title) {
  const normalizedTitle = normalizeTitle(title);

  try {
    const { data, error } = await supabase
      .from('breakdown_cache')
      .select('task_title_normalized, micro_steps, times_served')
      .limit(100);

    if (error) {
      throw error;
    }

    const matches = (data ?? [])
      .map((entry) => ({
        entry,
        score: similarityScore(normalizedTitle, entry.task_title_normalized),
      }))
      .filter(({ entry, score }) => score > 0.7 && validateSteps(entry.micro_steps))
      .sort((a, b) => b.score - a.score || (b.entry.times_served ?? 0) - (a.entry.times_served ?? 0));

    const match = matches[0]?.entry;
    return match ? validateSteps(match.micro_steps) : null;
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

export async function saveToBothCaches(title, steps) {
  const validSteps = validateSteps(steps);
  if (!validSteps) {
    return;
  }

  await saveToDeviceCache(title, validSteps);
  void queueCacheWrite({
    task_title_normalized: normalizeTitle(title),
    micro_steps: validSteps,
  });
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

function buildEdgePayload(task, userProfile) {
  const skipContext = getMostSkippedCategory(userProfile);

  return {
    taskTitle: task?.title ?? '',
    taskCategory: task?.category ?? null,
    skipCount: task?.skip_count ?? 0,
    userProfile: {
      peak_hours: userProfile?.peak_hours ?? null,
      most_skipped_category: skipContext.most_skipped_category,
      skip_rate: skipContext.skip_rate,
      preferred_step_count: userProfile?.preferred_step_count ?? 5,
      momentum: userProfile?.momentum ?? userProfile?.momentum_avg ?? 50,
      current_hour: new Date().getHours(),
    },
  };
}

function withTimeout(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Breakdown request timed out.')), timeoutMs);
    }),
  ]);
}

async function getPremiumBreakdown(task, userProfile) {
  const { data, error } = await withTimeout(
    supabase.functions.invoke('get-breakdown', {
      body: buildEdgePayload(task, userProfile),
    }),
    EDGE_TIMEOUT_MS,
  );

  if (error) {
    throw error;
  }

  const rawSteps = Array.isArray(data) ? data : data?.steps;
  return validateSteps(rawSteps);
}

export async function getBreakdown(task, userProfile = null, isPremium = false, isOnline = false) {
  const title = task?.title ?? '';
  const normalizedTitle = normalizeTitle(title);

  if (!normalizedTitle) {
    return templateBreakdown(task);
  }

  const deviceSteps = await getFromDeviceCache(title);
  if (deviceSteps) {
    return deviceSteps;
  }

  const supabaseSteps = await getSupabaseCache(title);
  if (supabaseSteps) {
    await saveToDeviceCache(title, supabaseSteps);
    return supabaseSteps;
  }

  if (!isPremium || !isOnline) {
    return templateBreakdown(task);
  }

  try {
    const aiSteps = await getPremiumBreakdown(task, userProfile);
    if (aiSteps) {
      await saveToBothCaches(title, aiSteps);
      return aiSteps;
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] edge function fallback:', error?.message ?? error);
    }
  }

  return templateBreakdown(task);
}

export async function prewarmDeviceCache(userId) {
  if (!userId) {
    return;
  }

  try {
    const network = await NetInfo.fetch();
    if (!network.isConnected) {
      return;
    }

    const { data, error } = await supabase
      .from('breakdown_cache')
      .select('task_title_normalized, micro_steps, times_served')
      .order('times_served', { ascending: false })
      .limit(50);

    if (error) {
      throw error;
    }

    await Promise.all(
      (data ?? []).map((entry) => {
        const steps = validateSteps(entry.micro_steps);
        if (!steps) {
          return Promise.resolve();
        }

        return saveToDeviceCache(entry.task_title_normalized, steps);
      }),
    );
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/breakdown] prewarm skipped:', error?.message ?? error);
    }
  }
}
