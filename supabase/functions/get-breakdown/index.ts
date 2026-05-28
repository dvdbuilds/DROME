import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { callAnthropicText, getAnthropicModel } from '../_shared/anthropic.ts';
import { checkRateLimit } from '../_shared/rateLimit.ts';

const REQUEST_TYPE = 'ai_breakdown';
const MAX_TITLE_LENGTH = 180;
const BREAKDOWN_PROMPT_VERSION = 'execution_v2';
const VALID_VARIANTS = ['default', 'smaller', 'alternate'] as const;
const AI_RATE_LIMITS = {
  free: 0,
  premium: 100,
} as const;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const SYSTEM_PROMPT = `You are DROME's behavioral execution assistant.
You help users start tasks they may be avoiding.
You do not motivate, hype, judge, or lecture.
You turn a task into small physical actions.

Breakdown philosophy:
- DROME breaks execution friction.
- DROME is not a tutorial app.
- Assume the user generally knows what the task means unless they explicitly ask for instructions.
- The goal is not "How do I do this task perfectly?"
- The goal is "What is the smallest next physical action that gets me moving?"

Rules:
- Do NOT turn normal tasks into tutorials.
- Do NOT provide recipe/manual/domain-instruction steps unless the task explicitly asks for a guide, tutorial, recipe, instructions, or how to.
- Focus on the first physical actions needed to begin.
- Prefer setup, opening, gathering, placing, clearing, standing up, writing, sending, checking.
- Avoid decision-heavy steps where possible.
- First step must take under 2 minutes.
- First step must require almost zero mental effort.
- Each step must be a single action.
- Steps should reduce avoidance, not explain the domain.
- Do not assume unnecessary specifics.
- If the task is broad, make the first steps about creating a starting point.
- Avoid expert/process details unless present in the task title.
- Do not use motivational language.
- Do not say "just".
- Do not include explanations outside JSON.
- Return only valid JSON.

Expected JSON response:
{
  "steps": [
    "Open the document",
    "Read the last paragraph",
    "Write one rough sentence"
  ],
  "suggested_step_count": number,
  "confidence": number,
  "source": "ai"
}

Examples:
Task: "make pizza"
Good steps:
- Walk to the kitchen.
- Clear one small space on the counter.
- Put any pizza ingredients you already have on the counter.
- Take out one pan or plate.
- Start the first prep action.

Task: "how to make pizza"
Instructional steps are allowed because the user asked how to do it.

Task: "study thermodynamics"
Good steps:
- Put your notes in front of you.
- Open the first page or topic list.
- Circle one topic to start with.
- Read the first worked example.
- Solve one small part.

Task: "write essay"
Good steps:
- Open the document.
- Write the title or topic at the top.
- Paste the assignment question.
- Write one rough bullet.
- Turn the bullet into one sentence.`;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

function errorResponse(errorType: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
  console.log('[get-breakdown] returning error', { error_type: errorType, status });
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

function sanitizeForPrompt(input: unknown, maxLength = MAX_TITLE_LENGTH) {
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
    .slice(0, maxLength);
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
    console.error('[get-breakdown] premium check failed');
    return false;
  }

  return data?.subscription === 'premium' && isFutureOrEmpty(data?.subscription_expires_at);
}

function safeNumber(value: unknown, fallback: number | null = null) {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

function safeTask(rawTask: Record<string, unknown> | null) {
  const title = sanitizeForPrompt(rawTask?.title);
  if (!title) return null;

  return {
    title,
    category: sanitizeForPrompt(rawTask?.category, 40) || null,
    importance: sanitizeForPrompt(rawTask?.importance, 40) || null,
    difficulty: safeNumber(rawTask?.difficulty),
    skip_count: safeNumber(rawTask?.skip_count, 0),
    estimated_minutes: safeNumber(rawTask?.estimated_minutes),
    due_date: sanitizeForPrompt(rawTask?.due_date, 40) || null,
    due_time: sanitizeForPrompt(rawTask?.due_time, 20) || null,
  };
}

function safeVariantType(value: unknown) {
  const variant = String(value ?? 'default');
  return VALID_VARIANTS.includes(variant as (typeof VALID_VARIANTS)[number])
    ? variant
    : 'default';
}

function safePreviousSteps(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((step) => sanitizeForPrompt(step, 120)).filter(Boolean).slice(0, 7);
}

function allowsInstructionalBreakdown(title: string) {
  return /\b(how to|guide|tutorial|recipe|instructions|steps to|teach me)\b/i.test(title);
}

function safeUserProfile(profile: Record<string, unknown> | null) {
  const summary = profile?.behavioral_profile_summary as Record<string, unknown> | null;
  const summaryPreferredStepCount = safeNumber(summary?.preferred_step_count, null);
  return {
    peak_hours: profile?.peak_hours ?? null,
    most_skipped_category: sanitizeForPrompt(profile?.most_skipped_category, 40) || null,
    skip_rate: safeNumber(profile?.skip_rate, 0),
    preferred_step_count: Math.max(3, Math.min(7, safeNumber(profile?.preferred_step_count, 5) ?? 5)),
    momentum: Math.max(0, Math.min(100, safeNumber(profile?.momentum, 50) ?? 50)),
    current_hour: Math.max(0, Math.min(23, safeNumber(profile?.current_hour, new Date().getHours()) ?? new Date().getHours())),
    avg_work_period_minutes: Math.max(
      5,
      Math.min(180, safeNumber(profile?.avg_work_period_minutes, 25) ?? 25),
    ),
    behavioral_profile_summary: {
      strongest_time_bucket: sanitizeForPrompt(summary?.strongest_time_bucket, 20) || null,
      preferred_step_count:
        summaryPreferredStepCount == null
          ? null
          : Math.max(3, Math.min(7, summaryPreferredStepCount)),
      avg_skips_before_completion: safeNumber(summary?.avg_skips_before_completion, null),
      momentum_avg: safeNumber(summary?.momentum_avg, null),
      has_enough_data: summary?.has_enough_data === true,
    },
  };
}

function startsDecisionHeavy(step: string) {
  return /^(decide|choose|figure out|determine|plan|think about|consider|research|learn|understand)\b/i.test(
    step.trim(),
  );
}

function hasMotivationalLanguage(step: string) {
  return /\b(just|you can|you've got this|don't worry|believe|motivat|push through)\b/i.test(step);
}

function looksLikeTutorialStep(step: string) {
  return /\b(knead|bake|preheat|mix|stir|cook until|season|boil|fry|simmer|install|configure|derive|calculate|prove|explain why|learn about|understand the theory|follow the prompt|confirm the appointment|say your preferred|listen to the greeting)\b/i.test(
    step,
  );
}

function needsExecutionRepair(steps: string[], taskTitle: string) {
  if (allowsInstructionalBreakdown(taskTitle)) {
    return steps.some((step) => hasMotivationalLanguage(step) || startsDecisionHeavy(step));
  }

  const tutorialLikeCount = steps.filter(looksLikeTutorialStep).length;
  return steps.some((step) => hasMotivationalLanguage(step) || startsDecisionHeavy(step)) || tutorialLikeCount >= 2;
}

function normalizeAiJson(value: unknown, taskTitle = '') {
  const parsed = value as Record<string, unknown>;
  const steps = Array.isArray(parsed?.steps)
    ? parsed.steps
        .map((step) => sanitizeForPrompt(step, 120))
        .filter(Boolean)
        .slice(0, 7)
    : [];

  if (steps.length > 0 && needsExecutionRepair(steps, taskTitle)) {
    throw new Error('execution_repair_needed');
  }

  return {
    steps,
    suggested_step_count: Math.max(steps.length, safeNumber(parsed?.suggested_step_count, steps.length) ?? steps.length),
    confidence: Math.max(0, Math.min(1, safeNumber(parsed?.confidence, 0.75) ?? 0.75)),
    source: 'ai',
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

async function parseClaudeJson(text: string, task: ReturnType<typeof safeTask>, profile: ReturnType<typeof safeUserProfile>) {
  try {
    return normalizeAiJson(extractJsonObject(text), task?.title ?? '');
  } catch (parseError) {
    const repairReason =
      parseError instanceof Error && parseError.message === 'execution_repair_needed'
        ? 'The steps looked too much like a tutorial or required too much thinking.'
        : 'The JSON was invalid.';
    const repair = await callAnthropicText({
      model: getAnthropicModel('fast'),
      system: SYSTEM_PROMPT,
      prompt: `Repair this response into DROME execution-start steps.

Reason repair is needed: ${repairReason}

Task title:
"""${task?.title ?? ''}"""

Instructional/tutorial output allowed: ${JSON.stringify(allowsInstructionalBreakdown(task?.title ?? ''))}

User context:
{
  "most_skipped_category": ${JSON.stringify(profile.most_skipped_category)},
  "preferred_step_count": ${JSON.stringify(profile.preferred_step_count)},
  "momentum": ${JSON.stringify(profile.momentum)},
  "skip_count": ${JSON.stringify(task?.skip_count)},
  "current_hour": ${JSON.stringify(profile.current_hour)},
  "avg_work_period_minutes": ${JSON.stringify(profile.avg_work_period_minutes)}
}

Bad response to repair:
${text.slice(0, 2500)}

Return only valid JSON in the expected shape. No markdown. No explanation.`,
      max_tokens: 600,
      temperature: 0,
    });

    if (!repair.ok || !repair.text) {
      throw new Error('invalid_json');
    }

    return normalizeAiJson(extractJsonObject(repair.text), task?.title ?? '');
  }
}

function buildPrompt(
  task: ReturnType<typeof safeTask>,
  profile: ReturnType<typeof safeUserProfile>,
  variantType = 'default',
  previousSteps: string[] = [],
) {
  const stepCount = profile.preferred_step_count;
  const variantInstruction =
    variantType === 'smaller'
      ? 'The previous breakdown steps were still too large. Generate smaller, more physical, lower-effort steps. Keep the same general direction but break the first actions down further.'
      : variantType === 'alternate'
        ? 'The previous breakdown did not help. Generate a different execution path. Do not repeat the same steps. Keep it start-focused and avoid tutorial/domain instructions.'
        : 'Generate the first useful execution-start breakdown for this task.';

  return `Break this task into ${stepCount} small physical actions.

Important:
- This is an execution-start breakdown, not a tutorial.
- Instructional/tutorial output is allowed only if "instructional_output_allowed" below is true.
- If instructional output is not allowed, do not explain the domain process. Help the user begin.
- Lower momentum or high skip count means the first steps should be more physical and easier.
- If behavioral profile data exists, adapt step count to preferred_step_count, make the first step smaller when avg_skips_before_completion is high, and keep the tone practical.
- Avoid judgment, pressure, or motivational language.
- Variant request: ${variantInstruction}

Task context:
{
  "category": ${JSON.stringify(task?.category)},
  "importance": ${JSON.stringify(task?.importance)},
  "difficulty": ${JSON.stringify(task?.difficulty)},
  "skip_count": ${JSON.stringify(task?.skip_count)},
  "estimated_minutes": ${JSON.stringify(task?.estimated_minutes)},
  "due_date_exists": ${JSON.stringify(Boolean(task?.due_date))},
  "due_time_exists": ${JSON.stringify(Boolean(task?.due_time))},
  "instructional_output_allowed": ${JSON.stringify(allowsInstructionalBreakdown(task?.title ?? ''))},
  "variant_type": ${JSON.stringify(variantType)}
}

User context:
{
  "peak_hours": ${JSON.stringify(profile.peak_hours)},
  "most_skipped_category": ${JSON.stringify(profile.most_skipped_category)},
  "skip_rate": ${JSON.stringify(profile.skip_rate)},
  "preferred_step_count": ${JSON.stringify(profile.preferred_step_count)},
  "momentum": ${JSON.stringify(profile.momentum)},
  "current_hour": ${JSON.stringify(profile.current_hour)},
  "avg_work_period_minutes": ${JSON.stringify(profile.avg_work_period_minutes)},
  "behavioral_profile_summary": ${JSON.stringify(profile.behavioral_profile_summary)}
}

Task title:
"""${task?.title}"""

Previous steps to avoid or refine:
${previousSteps.length ? JSON.stringify(previousSteps) : '[]'}

Before returning, check your steps:
- Reject or repair steps that look like a tutorial for a normal task.
- Reject or repair steps that assume unnecessary domain specifics.
- Reject or repair steps that are too large or decision-heavy.
- Reject or repair steps that explain concepts instead of creating movement.
- Reject or repair steps that use motivational language or the word "just".

Return JSON only.`;
}

Deno.serve(async (req) => {
  console.log('[get-breakdown] invoked');
  console.log('[get-breakdown] method', req.method);
  console.log('[get-breakdown] anthropic key exists', Boolean(Deno.env.get('ANTHROPIC_API_KEY')));

  if (req.method === 'OPTIONS') {
    console.log('[get-breakdown] handling OPTIONS');
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return errorResponse('invalid_body', 'Method not allowed.', 405);
  }

  try {
    const body = await req.json().catch(() => null);
    console.log('[get-breakdown] body parsed', Boolean(body));
    console.log('[get-breakdown] client is_premium value', body?.is_premium === true);

    const task = safeTask(body?.task as Record<string, unknown> | null);
    const userProfile = safeUserProfile((body?.userProfile ?? body?.user_profile) as Record<string, unknown> | null);
    const userId = String(body?.user_id ?? body?.userId ?? '');
    const variantType = safeVariantType(body?.variant_type);
    const previousSteps = safePreviousSteps(body?.previous_steps);
    const excludeVariantIds = Array.isArray(body?.exclude_variant_ids)
      ? body.exclude_variant_ids.filter(Boolean).map(String).slice(0, 20)
      : [];
    const forceRegenerate = body?.force_regenerate === true;
    const promptVersion = String(body?.prompt_version ?? BREAKDOWN_PROMPT_VERSION);
    console.log('[get-breakdown] task title exists', Boolean(task?.title));
    console.log('[get-breakdown] user_id exists', Boolean(userId));
    console.log('[get-breakdown] variant_type', variantType);
    console.log('[get-breakdown] prompt_version', promptVersion);
    console.log('[get-breakdown] excluded_variant_count', excludeVariantIds.length);
    console.log('[get-breakdown] force_regenerate', forceRegenerate);

    if (!task?.title) {
      return errorResponse('invalid_body', 'Add a task first.', 400);
    }

    if (!userId) {
      return errorResponse('invalid_body', 'Sign in again.', 401);
    }

    if (promptVersion !== BREAKDOWN_PROMPT_VERSION) {
      return errorResponse('invalid_body', 'Breakdown prompt version is stale.', 400);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
    console.log('[get-breakdown] supabase service client exists', Boolean(supabase));

    const isPremium = await verifyPremiumUser(userId, supabase);
    console.log('[get-breakdown] verified is_premium', isPremium);

    if (!isPremium) {
      return errorResponse('not_premium', 'AI breakdown requires premium.', 200, {
        steps: [],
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
      console.log('[get-breakdown] rate limit result', {
        user_id_exists: Boolean(userId),
        request_type: REQUEST_TYPE,
        is_premium: isPremium,
        selected_limit: rateLimit.selectedLimit,
        current_count_today: rateLimit.currentCountToday,
        remaining: rateLimit.remaining,
        allowed: rateLimit.allowed,
      });

      if (!rateLimit.allowed) {
        return errorResponse('rate_limited', 'AI Breakdown limit reached for today.', 429, {
          remaining: 0,
          reset_at: rateLimit.resetAt,
        });
      }
    } else {
      console.error('[get-breakdown] rate limit skipped: missing Supabase service env');
    }

    console.log('[get-breakdown] calling Anthropic');
    const result = await callAnthropicText({
      model: getAnthropicModel('fast'),
      system: SYSTEM_PROMPT,
      prompt: buildPrompt(task, userProfile, variantType, previousSteps),
      max_tokens: 700,
      temperature: 0.15,
    });

    console.log('[get-breakdown] Anthropic result ok', result.ok);
    console.log('[get-breakdown] Anthropic result reason', result.reason);

    if (!result.ok || !result.text) {
      return errorResponse(
        result.reason === 'missing_api_key' ? 'missing_key' : 'anthropic_error',
        'AI breakdown is unavailable right now.',
        502,
      );
    }

    try {
      const parsed = await parseClaudeJson(result.text, task, userProfile);
      console.log('[get-breakdown] JSON parse succeeded');
      console.log('[get-breakdown] step_count', parsed.steps.length);

      if (parsed.steps.length < 3) {
        return errorResponse('invalid_json', 'AI breakdown is unavailable right now.', 502);
      }

      return jsonResponse({
        success: true,
        ok: true,
        prompt_version: BREAKDOWN_PROMPT_VERSION,
        variant_type: variantType,
        ...parsed,
      });
    } catch {
      console.log('[get-breakdown] JSON parse failed');
      return errorResponse('invalid_json', 'AI breakdown is unavailable right now.', 502);
    }
  } catch (error) {
    console.error('[get-breakdown] safe failure', error instanceof Error ? error.message : 'unknown');
    return errorResponse('unknown', 'AI breakdown is unavailable right now.', 500);
  }
});
