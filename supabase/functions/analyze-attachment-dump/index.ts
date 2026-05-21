import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { callAnthropicContent, getAnthropicModel } from '../_shared/anthropic.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';

const REQUEST_TYPE = 'ai_attachment_dump';
const IMAGE_MAX_BASE64_CHARS = 14_000_000;
const TEXT_MAX_CHARS = 12_000;
const AI_RATE_LIMITS = {
  free: 0,
  premium: 50,
} as const;
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};
const IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const TEXT_TYPES = new Set(['text/plain']);
const PDF_TYPES = new Set(['application/pdf']);

const SYSTEM_PROMPT = `DROME turns screenshots, notes, files, and messy inputs into clear tasks and rhythms.

Rules:
- Extract only visible/clear actionable items.
- Do not invent details.
- Do not include private raw text in the response except short task/rhythm titles necessary for user review.
- Separate one-time tasks from recurring rhythms.
- If something repeats, classify as rhythm.
- If something is a one-time action, classify as task.
- If the image/file is not actionable, return can_extract_items false.
- Keep task titles short and actionable.
- Preserve dates/times only as structured hints.
- If handwritten/visual content is unclear, say no clear actions.
- Return only JSON.
- No markdown.

Expected response:
{
  "success": true,
  "can_extract_items": boolean,
  "reason": string | null,
  "tasks": [
    {
      "title": string,
      "category": "focus" | "routine" | "learning" | "health" | "personal",
      "importance": "low" | "medium" | "high",
      "estimated_minutes": number | null,
      "preferred_time": "anytime" | "morning" | "afternoon" | "evening" | "night",
      "due_date_hint": string | null,
      "due_time_hint": string | null,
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
  ]
}`;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

function errorResponse(errorType: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
  console.log('[analyze-attachment-dump] returning error', { error_type: errorType, status });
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
    console.error('[analyze-attachment-dump] premium check failed');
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

function safeTask(task: Record<string, unknown>) {
  const title = String(task?.title ?? '').trim().slice(0, 140);
  if (!title) return null;
  const category = ['focus', 'routine', 'learning', 'health', 'personal'].includes(String(task.category))
    ? String(task.category)
    : 'focus';
  const importance = ['low', 'medium', 'high'].includes(String(task.importance))
    ? String(task.importance)
    : 'medium';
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
    due_time_hint: safeTime(task.due_time_hint),
    confidence: clampConfidence(task.confidence),
  };
}

function safeDays(value: unknown) {
  if (!Array.isArray(value)) return null;
  const days = value.map((day) => String(day).toLowerCase()).filter(Boolean).slice(0, 7);
  return days.length ? days : null;
}

function safeRhythm(rhythm: Record<string, unknown>) {
  const title = String(rhythm?.title ?? '').trim().slice(0, 140);
  if (!title) return null;
  const frequency = ['daily', 'weekly', 'monthly', 'yearly', 'custom'].includes(String(rhythm.frequency))
    ? String(rhythm.frequency)
    : 'daily';
  const schedulingStyle = ['fixed', 'flexible'].includes(String(rhythm.scheduling_style))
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

  return {
    success: true,
    can_extract_items: Boolean(parsed.can_extract_items) && (tasks.length > 0 || rhythms.length > 0),
    can_extract_tasks: tasks.length > 0,
    reason: parsed.reason ? String(parsed.reason).slice(0, 120) : null,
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
  return normalizeAiJson(extractJsonObject(text));
}

Deno.serve(async (req) => {
  console.log('[analyze-attachment-dump] invoked');
  console.log('[analyze-attachment-dump] method', req.method);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return errorResponse('invalid_body', 'Method not allowed.', 405);
  }

  try {
    const body = await req.json().catch(() => null);
    const fileType = String(body?.file_type ?? '').toLowerCase();
    const source = ['camera', 'gallery', 'file'].includes(String(body?.source)) ? String(body.source) : 'file';
    const userId = String(body?.user_id ?? '');
    const fileBase64 = String(body?.file_base64 ?? '');
    const fileText = String(body?.file_text ?? '').slice(0, TEXT_MAX_CHARS);
    const isImage = IMAGE_TYPES.has(fileType);
    const isText = TEXT_TYPES.has(fileType);
    const isPdf = PDF_TYPES.has(fileType);

    console.log('[analyze-attachment-dump] body parsed', Boolean(body));
    console.log('[analyze-attachment-dump] user_id exists', Boolean(userId));
    console.log('[analyze-attachment-dump] source', source);
    console.log('[analyze-attachment-dump] file_type', fileType);
    console.log('[analyze-attachment-dump] file_base64 length', fileBase64.length);
    console.log('[analyze-attachment-dump] file_text length', fileText.length);

    if (!userId) {
      return errorResponse('invalid_body', 'Sign in again.', 401);
    }

    if (!isImage && !isText && !isPdf) {
      return errorResponse('unsupported_file', "This file type isn't supported yet.", 400);
    }

    if (isPdf) {
      return errorResponse('pdf_not_supported', "PDF analysis isn't fully connected yet.", 200, {
        can_extract_items: false,
        tasks: [],
        rhythms: [],
      });
    }

    if (isImage && (!fileBase64 || fileBase64.length > IMAGE_MAX_BASE64_CHARS)) {
      return errorResponse('invalid_body', 'This file is too large to analyze.', 413);
    }

    if (isText && !fileText) {
      return errorResponse('invalid_body', 'Could not read that file.', 400);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
    const isPremium = await verifyPremiumUser(userId, supabase);
    console.log('[analyze-attachment-dump] verified is_premium', isPremium);

    if (!isPremium) {
      return errorResponse('not_premium', 'Attachment Dump requires premium.', 200, {
        can_extract_items: false,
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
        'premium',
      );
      console.log('[analyze-attachment-dump] rate limit result', {
        request_type: REQUEST_TYPE,
        is_premium: isPremium,
        selected_limit: rateLimit.selectedLimit,
        current_count_today: rateLimit.currentCountToday,
        remaining: rateLimit.remaining,
        allowed: rateLimit.allowed,
      });
      if (!rateLimit.allowed) {
        return errorResponse('rate_limited', 'Attachment analysis limit reached for today.', 429, {
          remaining: 0,
          reset_at: rateLimit.resetAt,
        });
      }
    }

    const textPrompt = `Extract visible actionable tasks and recurring rhythms from this attachment.

If there are no clear actionable items, return:
{"success": true, "can_extract_items": false, "reason": "no_clear_actions", "tasks": [], "rhythms": []}`;

    const content = isImage
      ? [
          { type: 'text', text: textPrompt },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: fileType === 'image/jpg' ? 'image/jpeg' : fileType,
              data: fileBase64,
            },
          },
        ]
      : [
          {
            type: 'text',
            text: `${textPrompt}\n\nAttachment text:\n"""${fileText}"""`,
          },
        ];

    console.log('[analyze-attachment-dump] calling Anthropic');
    const result = await callAnthropicContent({
      model: getAnthropicModel('smart'),
      system: SYSTEM_PROMPT,
      content,
      max_tokens: 1600,
      temperature: 0.1,
    });

    console.log('[analyze-attachment-dump] Anthropic result ok', result.ok);
    console.log('[analyze-attachment-dump] Anthropic result reason', result.reason);

    if (!result.ok || !result.text) {
      const busy = ['overloaded_error', 'rate_limit_error'].includes(String(result.reason));
      return errorResponse(
        busy ? 'provider_busy' : result.reason === 'missing_api_key' ? 'missing_key' : 'anthropic_error',
        busy ? 'AI is busy right now. Try again in a moment.' : "Attachment analysis isn't available right now.",
        502,
      );
    }

    try {
      const parsed = await parseClaudeJson(result.text);
      console.log('[analyze-attachment-dump] JSON parse succeeded');
      console.log('[analyze-attachment-dump] counts', {
        task_count: parsed.tasks.length,
        rhythm_count: parsed.rhythms.length,
        can_extract_items: parsed.can_extract_items,
      });
      return jsonResponse({ ok: true, ...parsed });
    } catch {
      console.log('[analyze-attachment-dump] JSON parse failed');
      return errorResponse('invalid_json', "Attachment analysis isn't available right now.", 502);
    }
  } catch (error) {
    console.error('[analyze-attachment-dump] safe failure', error instanceof Error ? error.message : 'unknown');
    return errorResponse('unknown', "Attachment analysis isn't available right now.", 500);
  }
});
