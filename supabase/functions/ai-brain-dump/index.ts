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

const SYSTEM_PROMPT = `DROME turns messy user thoughts into clear actionable tasks.

Rules:
- Extract only real actionable tasks.
- Do not invent tasks that are not implied.
- Do not include vague emotional statements unless there is a clear action.
- Keep task titles short and actionable.
- Return only valid JSON.
- Do not include markdown.
- Do not include explanations outside JSON.

Expected response shape:
{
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
  ]
}`;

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

function normalizeAiJson(value: unknown) {
  const parsed = value as Record<string, unknown>;
  const tasks = Array.isArray(parsed?.tasks)
    ? parsed.tasks
        .map((task) => safeTask(task as Record<string, unknown>))
        .filter(Boolean)
        .slice(0, 20)
    : [];

  return {
    can_extract_tasks: Boolean(parsed?.can_extract_tasks) && tasks.length > 0,
    reason: parsed?.reason ? String(parsed.reason).slice(0, 160) : null,
    tasks,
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

    const prompt = `Extract actionable task drafts from this brain dump.

Return JSON only. If there are no clear tasks, return:
{"can_extract_tasks": false, "reason": "No clear tasks found.", "tasks": []}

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
      console.log('[ai-brain-dump] JSON parse succeeded');
      console.log('[ai-brain-dump] task_count', parsed.tasks.length);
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
