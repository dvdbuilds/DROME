import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { callAnthropicText, getAnthropicModel } from '../_shared/anthropic.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';

const MAX_INPUT_LENGTH = 2500;
const REQUEST_TYPE = 'ai_rhythm_parse';
const AI_RATE_LIMITS = {
  free: 0,
  premium: 100,
} as const;
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const SYSTEM_PROMPT = `DROME turns natural language into structured tasks and rhythms.

Rules:
- Extract rhythms only when there is a clear recurring action.
- Extract one-time tasks only when there is a clear non-recurring action.
- Detect mixed inputs.
- Detect multiple rhythms if user gives multiple.
- If the user writes multiple recurring commitments in one sentence, split them into separate rhythms even if they are not separated by commas.
- Do not merge multiple action verbs into one rhythm title.
- If a title contains multiple unrelated actions like "workout read journal", that is probably a parsing error. Split it.
- One recurrence phrase usually belongs to the action immediately before it.
- Multiple recurrence phrases usually mean multiple rhythms.
- Do not invent rhythms or tasks.
- If input is vague, ask for clarification.
- If frequency is too high for a rhythm, suggest a nudge.
- Do not include explanations outside JSON.
- Return only valid JSON.

Expected JSON:
{
  "input_type": "one_time_task" | "recurring_rhythm" | "mixed" | "multi_item_dump" | "nudge" | "too_vague" | "unknown",
  "needs_clarification": boolean,
  "suggested_destination": "tasks" | "rhythms" | "brain_dump" | "nudge" | null,
  "message": string | null,
  "tasks": [
    {
      "title": string,
      "category": string | null,
      "importance": string | null,
      "estimated_minutes": number | null,
      "preferred_time": string | null,
      "due_date_hint": string | null,
      "confidence": number
    }
  ],
  "rhythms": [
    {
      "title": string,
      "frequency": "daily" | "weekly" | "monthly" | "yearly" | "custom",
      "scheduling_style": "fixed" | "flexible",
      "fixed_days": string[] | null,
      "preferred_days": string[] | null,
      "fixed_dates": number[] | null,
      "target_frequency_count": number | null,
      "target_frequency_unit": "week" | "month" | null,
      "preferred_time": "anytime" | "morning" | "afternoon" | "evening" | "night",
      "scheduled_time": string | null,
      "estimated_minutes": number | null,
      "auto_surface": true,
      "needs_breakdown": false,
      "confidence": number
    }
  ],
  "nudges": [],
  "suggested_alternative": null | "nudge",
  "confidence": number
}

Examples:
Input: "workout every morning read every night journal every sunday"
Correct rhythms:
- workout, daily, preferred_time morning
- read, daily, preferred_time night
- journal, weekly, fixed_days ["sunday"]

Input: "gym every monday wednesday friday study every night"
Correct rhythms:
- gym, weekly, fixed_days ["monday", "wednesday", "friday"]
- study, daily, preferred_time night

Input: "buy soap workout every morning read every night"
Correct:
- task: buy soap
- rhythm: workout, daily, morning
- rhythm: read, daily, night`;

const DAY_NAMES: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

function errorResponse(errorType: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
  console.log('[parse-rhythm] returning error', { error_type: errorType, status });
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

function countRecurrenceMarkers(text: string) {
  return text.toLowerCase().match(
    /\b(?:every\s+(?:morning|afternoon|evening|night|day|week|month|year|weekdays?|weekends?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|monthly|yearly|(?:\d+|once|twice|one|two|three|four|five|six|seven)\s+times?\s+a\s+(?:week|month))\b/g,
  )?.length ?? 0;
}

function safeSegments(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map((segment) => sanitizeText(segment))
    .filter(Boolean)
    .slice(0, 12);
}

function isFutureOrEmpty(timestamp: unknown) {
  if (!timestamp) return true;
  const expiresAt = new Date(String(timestamp)).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function verifyPremiumUser(userId: string, supabase: ReturnType<typeof createClient> | null) {
  if (!supabase) return false;

  const { data, error } = await supabase
    .from('users')
    .select('subscription, subscription_expires_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    console.error('[parse-rhythm] premium check failed');
    return false;
  }

  return data?.subscription === 'premium' && isFutureOrEmpty(data?.subscription_expires_at);
}

function clampConfidence(value: unknown, fallback = 0.7) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(parsed, 1));
}

function safeTime(value: unknown) {
  const text = String(value ?? '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : null;
}

function safeDays(value: unknown) {
  if (!Array.isArray(value)) return null;
  const days = value
    .map((day) => {
      if (typeof day === 'number') return day;
      return DAY_NAMES[String(day).toLowerCase()];
    })
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return days.length ? [...new Set(days)] : null;
}

function safeTask(task: Record<string, unknown>) {
  const title = String(task?.title ?? '').trim().slice(0, 140);
  if (!title) return null;
  const category = ['focus', 'routine', 'learning', 'health', 'personal'].includes(String(task.category))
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
  return {
    title,
    category,
    importance,
    estimated_minutes: Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 240) : null,
    preferred_time: preferredTime,
    due_date_hint: task.due_date_hint ? String(task.due_date_hint).slice(0, 80) : null,
    confidence: clampConfidence(task.confidence),
  };
}

function safeRhythm(rhythm: Record<string, unknown>) {
  const title = String(rhythm?.title ?? '').trim().slice(0, 140);
  if (!title) return null;
  const frequency = ['daily', 'weekly', 'monthly', 'yearly', 'custom'].includes(String(rhythm.frequency))
    ? String(rhythm.frequency)
    : 'daily';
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
  const estimated = Number(rhythm.estimated_minutes);
  const targetCount = Number(rhythm.target_frequency_count);
  const fixedDates = Array.isArray(rhythm.fixed_dates)
    ? rhythm.fixed_dates.map(Number).filter((day) => day >= 1 && day <= 31)
    : null;

  return {
    title,
    frequency,
    scheduling_style: schedulingStyle,
    fixed_days: safeDays(rhythm.fixed_days),
    preferred_days: safeDays(rhythm.preferred_days),
    fixed_dates: fixedDates?.length ? fixedDates : null,
    target_frequency_count: Number.isFinite(targetCount) && targetCount > 0 ? Math.min(targetCount, 31) : null,
    target_frequency_unit: ['week', 'month'].includes(String(rhythm.target_frequency_unit))
      ? String(rhythm.target_frequency_unit)
      : null,
    preferred_time: preferredTime,
    scheduled_time: safeTime(rhythm.scheduled_time),
    estimated_minutes: Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 480) : null,
    auto_surface: true,
    needs_breakdown: false,
    confidence: clampConfidence(rhythm.confidence),
  };
}

function normalizeAiJson(value: unknown) {
  const parsed = value as Record<string, unknown>;
  const tasks = Array.isArray(parsed?.tasks)
    ? parsed.tasks.map((task) => safeTask(task as Record<string, unknown>)).filter(Boolean).slice(0, 20)
    : [];
  const rhythms = Array.isArray(parsed?.rhythms)
    ? parsed.rhythms.map((rhythm) => safeRhythm(rhythm as Record<string, unknown>)).filter(Boolean).slice(0, 12)
    : [];
  const inputType = ['one_time_task', 'recurring_rhythm', 'mixed', 'multi_item_dump', 'nudge', 'too_vague', 'unknown'].includes(
    String(parsed.input_type),
  )
    ? String(parsed.input_type)
    : tasks.length && rhythms.length
      ? 'mixed'
      : rhythms.length
        ? 'recurring_rhythm'
        : tasks.length > 1
          ? 'multi_item_dump'
          : tasks.length === 1
            ? 'one_time_task'
            : 'unknown';

  return {
    input_type: inputType,
    needs_clarification: Boolean(parsed.needs_clarification),
    suggested_destination: parsed.suggested_destination ?? null,
    message: parsed.message ? String(parsed.message).slice(0, 180) : null,
    tasks,
    rhythms,
    nudges: Array.isArray(parsed.nudges) ? parsed.nudges.slice(0, 6) : [],
    suggested_alternative: parsed.suggested_alternative ?? null,
    confidence: clampConfidence(parsed.confidence),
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
      prompt: `Repair this into the expected DROME natural input JSON shape. Return only JSON:\n\n${text.slice(0, 3500)}`,
      max_tokens: 1200,
      temperature: 0,
    });

    if (!repair.ok || !repair.text) {
      throw new Error('invalid_json');
    }

    return normalizeAiJson(extractJsonObject(repair.text));
  }
}

Deno.serve(async (req) => {
  console.log('[parse-rhythm] invoked');
  console.log('[parse-rhythm] method', req.method);
  console.log('[parse-rhythm] anthropic key exists', Boolean(Deno.env.get('ANTHROPIC_API_KEY')));

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return errorResponse('invalid_body', 'Method not allowed.', 405);
  }

  try {
    const body = await req.json().catch(() => null);
    console.log('[parse-rhythm] body parsed', Boolean(body));
    const text = sanitizeText(body?.text);
    const detectedSegments = safeSegments(body?.detected_segments);
    const userId = String(body?.user_id ?? '');
    const source = body?.source === 'brain_dump' ? 'brain_dump' : 'rhythm_nlp';
    console.log('[parse-rhythm] text length', text.length);
    console.log('[parse-rhythm] recurrence_marker_count', countRecurrenceMarkers(text));
    console.log('[parse-rhythm] detected_segment_count', detectedSegments.length);
    console.log('[parse-rhythm] user_id exists', Boolean(userId));
    console.log('[parse-rhythm] source', source);

    if (!text) {
      return errorResponse('invalid_body', 'Add something first.', 400);
    }

    if (!userId) {
      return errorResponse('invalid_body', 'Sign in again.', 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
    const isPremium = await verifyPremiumUser(userId, supabase);
    console.log('[parse-rhythm] verified is_premium', isPremium);

    if (!isPremium) {
      return errorResponse('not_premium', 'AI parsing requires premium.', 200, {
        tasks: [],
        rhythms: [],
        nudges: [],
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
      console.log('[parse-rhythm] rate limit result', {
        user_id_exists: Boolean(userId),
        request_type: REQUEST_TYPE,
        is_premium: isPremium,
        selected_limit: rateLimit.selectedLimit,
        current_count_today: rateLimit.currentCountToday,
        remaining: rateLimit.remaining,
        allowed: rateLimit.allowed,
      });
      if (!rateLimit.allowed) {
        return errorResponse('rate_limited', 'AI rhythm parsing limit reached for today.', 429, {
          remaining: 0,
          reset_at: rateLimit.resetAt,
        });
      }
    }

    const segmentHint = detectedSegments.length > 1
      ? `\nThe input appears to contain multiple recurring commitments. Detected segments:\n${detectedSegments
          .map((segment, index) => `${index + 1}. ${segment}`)
          .join('\n')}\nReturn one rhythm per segment. Do not merge them.\n`
      : '';

    const prompt = `Classify and extract tasks/rhythms from this DROME natural input.

Source: ${source}

If the user says something like "drink water every 5 minutes", return input_type "nudge".
If the input is vague, return input_type "too_vague" and no tasks/rhythms.
${segmentHint}

Input:
"""${text}"""`;

    console.log('[parse-rhythm] calling Anthropic');
    const result = await callAnthropicText({
      model: getAnthropicModel('fast'),
      system: SYSTEM_PROMPT,
      prompt,
      max_tokens: 1400,
      temperature: 0.1,
    });

    console.log('[parse-rhythm] Anthropic result ok', result.ok);
    console.log('[parse-rhythm] Anthropic result reason', result.reason);

    if (!result.ok || !result.text) {
      return errorResponse(
        result.reason === 'missing_api_key' ? 'missing_key' : 'anthropic_error',
        'AI parsing is unavailable right now.',
        502,
      );
    }

    try {
      const parsed = await parseClaudeJson(result.text);
      console.log('[parse-rhythm] JSON parse succeeded');
      console.log('[parse-rhythm] counts', {
        task_count: parsed.tasks.length,
        rhythm_count: parsed.rhythms.length,
      });
      return jsonResponse({ success: true, ok: true, ...parsed });
    } catch {
      console.log('[parse-rhythm] JSON parse failed');
      return errorResponse('invalid_json', 'AI parsing is unavailable right now.', 502);
    }
  } catch (error) {
    console.error('[parse-rhythm] safe failure', error instanceof Error ? error.message : 'unknown');
    return errorResponse('unknown', 'AI parsing is unavailable right now.', 500);
  }
});
