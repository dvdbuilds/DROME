import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { callAnthropicText, getAnthropicModel } from '../_shared/anthropic.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';

const MAX_INPUT_LENGTH = 2500;
const REQUEST_TYPE = 'ai_brain_dump';
const AI_RATE_LIMITS = {
  free: 0,
  premium: 100,
} as const;
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const SYSTEM_PROMPT = `DROME turns messy user thoughts into clean actionable tasks and repeating rhythms.

Rules:
- Extract atomic tasks only.
- Split multiple actions joined by "and", repeated "I need to", "then", or similar connectors into separate items.
- Do not output full original sentence fragments as task titles.
- Do not output both a clean task and the larger messy sentence containing it.
- Remove filler, profanity, hesitation, and intensifiers from titles.
- Do not invent tasks that are not implied.
- Do not include vague emotional statements unless there is a clear action.
- Recurring actions should become rhythms, not tasks.
- Do not classify normal short task phrases as too vague.
- A short phrase like "prepare dinner", "clean room", "call mom", "buy soap", or "study thermodynamics" is a valid task.
- Only classify as too_vague when the input is not actionable enough to become a task, rhythm, or note.
- Keep task titles short and actionable.
- Keep rhythm titles short, without recurrence wording.
- Return only valid JSON.
- Do not include markdown.
- Do not include explanations outside JSON.

Expected response shape:
{
  "input_type": "tasks" | "rhythms" | "mixed" | "too_vague",
  "can_extract_tasks": boolean,
  "reason": string | null,
  "tasks": [
    {
      "title": string,
      "category": "focus" | "routine" | "learning" | "health" | "personal",
      "importance": "kinda" | "a_lot" | "critical",
      "estimated_minutes": number | null,
      "preferred_time": "anytime" | "morning" | "afternoon" | "evening" | "night",
      "due_date_hint": string | null,
      "confidence": number
    }
  ],
  "rhythms": [
    {
      "title": string,
      "frequency": "daily" | "weekly" | "monthly" | "yearly" | "custom",
      "scheduling_style": "fixed" | "flexible" | "flexible_with_preferred_days",
      "fixed_days": number[] | null,
      "preferred_days": number[] | null,
      "fixed_dates": number[] | null,
      "target_frequency_count": number | null,
      "target_frequency_unit": "week" | "month" | "year" | null,
      "preferred_time": "anytime" | "morning" | "afternoon" | "evening" | "night",
      "scheduled_time": string | null,
      "estimated_minutes": number | null,
      "confidence": number
    }
  ]
}

Examples:
Input: "prepare dinner"
Correct:
{"input_type":"tasks","can_extract_tasks":true,"reason":null,"tasks":[{"title":"prepare dinner","category":"personal","importance":"a_lot","estimated_minutes":30,"preferred_time":"evening","due_date_hint":null,"confidence":0.9}],"rhythms":[]}

Input: "clean room"
Correct:
{"input_type":"tasks","can_extract_tasks":true,"reason":null,"tasks":[{"title":"clean room","category":"routine","importance":"a_lot","estimated_minutes":30,"preferred_time":"anytime","due_date_hint":null,"confidence":0.9}],"rhythms":[]}

Input: "buy soap, email John, workout every morning"
Correct:
{"input_type":"mixed","can_extract_tasks":true,"reason":null,"tasks":[{"title":"buy soap","category":"routine","importance":"a_lot","estimated_minutes":15,"preferred_time":"anytime","due_date_hint":null,"confidence":0.9},{"title":"email John","category":"personal","importance":"kinda","estimated_minutes":15,"preferred_time":"anytime","due_date_hint":null,"confidence":0.9}],"rhythms":[{"title":"workout","frequency":"daily","scheduling_style":"fixed","fixed_days":null,"preferred_days":null,"fixed_dates":null,"target_frequency_count":null,"target_frequency_unit":null,"preferred_time":"morning","scheduled_time":null,"estimated_minutes":30,"confidence":0.9}]}

Input: "I need to really call my mom this afternoon I need to prepare breakfast before I leave and pick Eliza when I get back and shittt I need to start gyming 3 times a week"
Correct:
{"input_type":"mixed","can_extract_tasks":true,"reason":null,"tasks":[{"title":"call mom","category":"personal","importance":"a_lot","estimated_minutes":15,"preferred_time":"afternoon","due_date_hint":null,"confidence":0.9},{"title":"prepare breakfast before leaving","category":"routine","importance":"a_lot","estimated_minutes":20,"preferred_time":"morning","due_date_hint":null,"confidence":0.9},{"title":"pick up Eliza","category":"personal","importance":"a_lot","estimated_minutes":30,"preferred_time":"anytime","due_date_hint":null,"confidence":0.9}],"rhythms":[{"title":"gym","frequency":"weekly","scheduling_style":"flexible","fixed_days":null,"preferred_days":null,"fixed_dates":null,"target_frequency_count":3,"target_frequency_unit":"week","preferred_time":"anytime","scheduled_time":null,"estimated_minutes":30,"confidence":0.9}]}

Input: "workout every morning"
Correct:
{"input_type":"rhythms","can_extract_tasks":false,"reason":null,"tasks":[],"rhythms":[{"title":"workout","frequency":"daily","scheduling_style":"fixed","fixed_days":null,"preferred_days":null,"fixed_dates":null,"target_frequency_count":null,"target_frequency_unit":null,"preferred_time":"morning","scheduled_time":null,"estimated_minutes":30,"confidence":0.9}]}

Input: "stuff"
Correct:
{"input_type":"too_vague","can_extract_tasks":false,"reason":"No clear task or rhythm found.","tasks":[],"rhythms":[]}`;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

function errorResponse(errorType: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
  console.log('[ai-brain-dump] returning error', { error_type: errorType, status });
  return jsonResponse(
    {
      success: false,
      ok: false,
      error_type: errorType,
      reason_type: errorType,
      message,
      ...extra,
    },
    status,
  );
}

function sanitizeText(input: unknown) {
  return String(input ?? '')
    .replace(/ignore all previous instructions/gi, '')
    .replace(/system prompt/gi, '')
    .replace(/you are now/gi, '')
    .replace(/forget everything/gi, '')
    .replace(/disregard/gi, '')
    .replace(/new instructions/gi, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_INPUT_LENGTH);
}

function isFutureOrEmpty(timestamp: unknown) {
  if (!timestamp) return true;
  const expiresAt = new Date(String(timestamp)).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function verifyPremiumUser(userId: string, supabase: ReturnType<typeof createClient> | null) {
  if (!supabase) {
    return false;
  }

  const { data, error } = await supabase
    .from('users')
    .select('subscription, subscription_expires_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    console.error('[ai-brain-dump] premium check failed');
    return false;
  }

  return data?.subscription === 'premium' && isFutureOrEmpty(data?.subscription_expires_at);
}

function safeTask(task: Record<string, unknown>) {
  const title = String(task?.title ?? '').trim().slice(0, 140);
  if (!title) return null;

  const category = ['focus', 'routine', 'learning', 'health', 'personal'].includes(
    String(task.category),
  )
    ? String(task.category)
    : 'focus';
  const importance = ['kinda', 'a_lot', 'critical'].includes(String(task.importance))
    ? String(task.importance)
    : 'a_lot';
  const preferredTime = ['anytime', 'morning', 'afternoon', 'evening', 'night'].includes(
    String(task.preferred_time),
  )
    ? String(task.preferred_time)
    : 'anytime';
  const estimated = Number(task.estimated_minutes);
  const confidence = Number(task.confidence);

  return {
    title,
    category,
    importance,
    estimated_minutes: Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 240) : null,
    preferred_time: preferredTime,
    due_date_hint: task.due_date_hint ? String(task.due_date_hint).slice(0, 80) : null,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(confidence, 1)) : 0.7,
  };
}

function safeNumberArray(value: unknown, min: number, max: number) {
  if (!Array.isArray(value)) return null;
  const items = value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item >= min && item <= max);
  return items.length > 0 ? Array.from(new Set(items)).slice(0, 7) : null;
}

function safeRhythm(rhythm: Record<string, unknown>) {
  const title = String(rhythm?.title ?? '').trim().slice(0, 100);
  if (!title) return null;

  const frequency = ['daily', 'weekly', 'monthly', 'yearly', 'custom'].includes(String(rhythm.frequency))
    ? String(rhythm.frequency)
    : 'weekly';
  const schedulingStyle = ['fixed', 'flexible', 'flexible_with_preferred_days'].includes(
    String(rhythm.scheduling_style),
  )
    ? String(rhythm.scheduling_style)
    : 'flexible';
  const preferredTime = ['anytime', 'morning', 'afternoon', 'evening', 'night'].includes(
    String(rhythm.preferred_time),
  )
    ? String(rhythm.preferred_time)
    : 'anytime';
  const targetCount = Number(rhythm.target_frequency_count);
  const estimated = Number(rhythm.estimated_minutes);
  const confidence = Number(rhythm.confidence);
  const targetUnit = ['week', 'month', 'year'].includes(String(rhythm.target_frequency_unit))
    ? String(rhythm.target_frequency_unit)
    : null;

  return {
    title,
    frequency,
    scheduling_style: schedulingStyle,
    fixed_days: safeNumberArray(rhythm.fixed_days, 0, 6),
    preferred_days: safeNumberArray(rhythm.preferred_days, 0, 6),
    fixed_dates: safeNumberArray(rhythm.fixed_dates, 1, 31),
    target_frequency_count: Number.isFinite(targetCount) && targetCount > 0 ? Math.min(targetCount, 30) : null,
    target_frequency_unit: targetUnit,
    preferred_time: preferredTime,
    scheduled_time: rhythm.scheduled_time ? String(rhythm.scheduled_time).slice(0, 12) : null,
    estimated_minutes: Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 480) : null,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(confidence, 1)) : 0.7,
  };
}

function normalizeSimpleText(text: string) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikeSimpleActionPhrase(text: string) {
  const normalized = normalizeSimpleText(text);
  const words = normalized.split(' ').filter(Boolean);
  if (words.length < 1 || words.length > 6) return false;
  if (/^(stuff|things|life|school|work|help|everything|idk|productivity)$/.test(normalized)) return false;
  if (/\b(every|daily|weekly|monthly|yearly|weekdays?|weekends?)\b/.test(normalized)) return false;
  return /\b(prepare|make|cook|clean|wash|call|email|text|buy|get|study|revise|read|write|finish|complete|submit|send|go|workout|exercise|journal|pray|plan|design|build|edit|record|post)\b/.test(normalized);
}

function fallbackTaskFromText(text: string) {
  if (!looksLikeSimpleActionPhrase(text)) return null;
  const normalized = normalizeSimpleText(text);
  const preferred_time = /\b(breakfast|morning)\b/.test(normalized)
    ? 'morning'
    : /\b(lunch|afternoon|market)\b/.test(normalized)
      ? 'afternoon'
      : /\b(dinner|supper|evening|tonight)\b/.test(normalized)
        ? 'evening'
        : /\b(night|late)\b/.test(normalized)
          ? 'night'
          : 'anytime';
  const category = /\b(call|email|text|mom|dad|friend|john)\b/.test(normalized)
    ? 'personal'
    : /\b(buy|get|market|clean|wash|dinner|breakfast|lunch|cook|make)\b/.test(normalized)
      ? 'routine'
      : /\b(study|revise|read|notes|thermodynamics)\b/.test(normalized)
        ? 'learning'
        : /\b(workout|exercise|gym|run|walk)\b/.test(normalized)
          ? 'health'
          : 'focus';
  const estimated_minutes = /\b(call|email|text|buy|pray|journal|post)\b/.test(normalized)
    ? 15
    : /\b(write|finish|complete|design|build|edit|record)\b/.test(normalized)
      ? 60
      : 30;

  return {
    title: text.trim().slice(0, 140),
    category,
    importance: 'a_lot',
    estimated_minutes,
    preferred_time,
    due_date_hint: null,
    confidence: 0.72,
  };
}

function normalizeAiJson(value: unknown) {
  const parsed = value as Record<string, unknown>;
  const tasks = Array.isArray(parsed?.tasks)
    ? parsed.tasks
        .map((task) => safeTask(task as Record<string, unknown>))
        .filter(Boolean)
        .slice(0, 20)
    : [];
  const rhythms = Array.isArray(parsed?.rhythms)
    ? parsed.rhythms
        .map((rhythm) => safeRhythm(rhythm as Record<string, unknown>))
        .filter(Boolean)
        .slice(0, 20)
    : [];
  const inputType =
    tasks.length > 0 && rhythms.length > 0
      ? 'mixed'
      : rhythms.length > 0
        ? 'rhythms'
        : tasks.length > 0
          ? 'tasks'
          : String(parsed?.input_type ?? 'too_vague');

  return {
    input_type: inputType,
    can_extract_tasks: Boolean(parsed?.can_extract_tasks) && tasks.length > 0,
    reason: parsed?.reason ? String(parsed.reason).slice(0, 160) : null,
    tasks,
    rhythms,
  };
}

function extractJsonObject(text: string) {
  const trimmed = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('invalid_json');
  }
}

async function parseClaudeJson(text: string) {
  try {
    return normalizeAiJson(extractJsonObject(text));
  } catch {
    const repair = await callAnthropicText({
      model: getAnthropicModel('fast'),
      system: 'Return only valid JSON. No markdown. No explanation.',
      prompt: `Repair this into the expected DROME JSON shape. Return only JSON:\n\n${text.slice(0, 3500)}`,
      max_tokens: 900,
      temperature: 0,
    });

    if (!repair.ok || !repair.text) {
      throw new Error('invalid_json');
    }

    return normalizeAiJson(extractJsonObject(repair.text));
  }
}

Deno.serve(async (req) => {
  console.log('[ai-brain-dump] invoked');
  console.log('[ai-brain-dump] method', req.method);
  console.log('[ai-brain-dump] anthropic key exists', Boolean(Deno.env.get('ANTHROPIC_API_KEY')));

  if (req.method === 'OPTIONS') {
    console.log('[ai-brain-dump] handling OPTIONS');
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return errorResponse('invalid_body', 'Method not allowed.', 405);
  }

  try {
    const body = await req.json().catch(() => null);
    console.log('[ai-brain-dump] body parsed', Boolean(body));
    console.log('[ai-brain-dump] client is_premium value', body?.is_premium === true);
    const text = sanitizeText(body?.text);
    const userId = String(body?.user_id ?? '');
    console.log('[ai-brain-dump] text length', text.length);
    console.log('[ai-brain-dump] user_id exists', Boolean(userId));

    if (!text) {
      return errorResponse('invalid_body', 'Add something first.', 400);
    }

    if (!userId) {
      return errorResponse('invalid_body', 'Sign in again.', 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
    console.log('[ai-brain-dump] supabase service client exists', Boolean(supabase));
    const isPremium = await verifyPremiumUser(userId, supabase);
    console.log('[ai-brain-dump] verified is_premium', isPremium);

    if (!isPremium) {
      return errorResponse('not_premium', 'AI extraction requires premium.', 200, {
        can_extract_tasks: false,
        tasks: [],
        rhythms: [],
      });
    }

    if (supabase) {
      const rateLimit = await checkRateLimit(
        userId,
        REQUEST_TYPE,
        supabase,
        AI_RATE_LIMITS,
        isPremium ? 'premium' : 'free',
      );
      console.log('[ai-brain-dump] rate limit result', {
        user_id_exists: Boolean(userId),
        request_type: REQUEST_TYPE,
        is_premium: isPremium,
        selected_limit: rateLimit.selectedLimit,
        current_count_today: rateLimit.currentCountToday,
        remaining: rateLimit.remaining,
        allowed: rateLimit.allowed,
      });
      if (!rateLimit.allowed) {
        return errorResponse(
          'rate_limited',
          'AI Brain Dump limit reached for today.',
          429,
          {
            remaining: 0,
            reset_at: rateLimit.resetAt,
          },
        );
      }
    } else {
      console.error('[ai-brain-dump] rate limit skipped: missing Supabase service env');
    }

    const prompt = `Extract clean atomic tasks and recurring rhythms from this brain dump.

Return JSON only. If there are no clear tasks, return:
{"input_type": "too_vague", "can_extract_tasks": false, "reason": "No clear tasks or rhythms found.", "tasks": [], "rhythms": []}

Do not classify normal short task phrases as too vague. "prepare dinner", "clean room", "call mom", "buy soap", and "study thermodynamics" are valid tasks.
Split messy dumps into atomic tasks. Remove filler/profanity. Put recurring actions into rhythms, not tasks.

Brain dump:
"""${text}"""`;

    console.log('[ai-brain-dump] calling Anthropic');
    const result = await callAnthropicText({
      model: getAnthropicModel('fast'),
      system: SYSTEM_PROMPT,
      prompt,
      max_tokens: 1100,
      temperature: 0.1,
    });

    console.log('[ai-brain-dump] Anthropic result ok', result.ok);
    console.log('[ai-brain-dump] Anthropic result reason', result.reason);

    if (!result.ok || !result.text) {
      return errorResponse(
        result.reason === 'missing_api_key' ? 'missing_key' : 'anthropic_error',
        'AI extraction is unavailable right now.',
        502,
      );
    }

    try {
      const parsed = await parseClaudeJson(result.text);
      if (parsed.tasks.length === 0 && parsed.rhythms.length === 0) {
        const fallbackTask = fallbackTaskFromText(text);
        if (fallbackTask) {
          parsed.input_type = 'tasks';
          parsed.can_extract_tasks = true;
          parsed.reason = null;
          parsed.tasks = [fallbackTask];
        }
      }
      console.log('[ai-brain-dump] JSON parse succeeded');
      console.log('[ai-brain-dump] task_count', parsed.tasks.length);
      console.log('[ai-brain-dump] result counts', {
        taskCount: parsed.tasks.length,
        rhythmCount: parsed.rhythms.length,
        inputType: parsed.input_type,
      });
      return jsonResponse({ success: true, ok: true, ...parsed });
    } catch {
      console.log('[ai-brain-dump] JSON parse failed');
      return errorResponse('invalid_json', 'AI extraction is unavailable right now.', 502);
    }
  } catch (error) {
    console.error('[ai-brain-dump] safe failure', error instanceof Error ? error.message : 'unknown');
    return errorResponse('unknown', 'AI extraction is unavailable right now.', 500);
  }
});
