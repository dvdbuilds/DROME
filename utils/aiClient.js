import { supabase } from './supabase';
import { detectRecurringSegments } from './rhythmParser';
import { withTimeout } from './apiWrapper';
import { getFriendlyErrorMessage } from './errorMessages';
import { sanitizeUserPromptInput } from './aiSecurity';
import { trackEvent } from './analytics';

const AI_TIMEOUT_MS = 12000;

function friendlyReason(error) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  if (message.includes('timeout')) return 'timeout';
  if (message.includes('network')) return 'network';
  return 'edge_function_unavailable';
}

function normalizeBrainDumpTask(task, index) {
  const importance = task.importance ?? 'a_lot';
  const dueDate = dueDateFromHint(task.due_date_hint);
  return {
    id: `ai-draft-${Date.now()}-${index}`,
    selected: true,
    title: String(task.title ?? '').trim(),
    category: task.category ?? 'focus',
    importance,
    difficulty: importance === 'critical' ? '5' : importance === 'a_lot' ? '3' : '1',
    estimated_minutes: task.estimated_minutes ?? null,
    preferred_time: task.preferred_time ?? 'anytime',
    due_date: dueDate,
    due_time: null,
    due_date_hint: task.due_date_hint ?? null,
    confidence: task.confidence ?? null,
  };
}

function normalizeAiRhythm(rhythm, index) {
  const title = String(rhythm?.title ?? '').trim();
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
  const confidence = Number(rhythm.confidence);

  return {
    id: `ai-rhythm-${Date.now()}-${index}`,
    selected: true,
    title,
    frequency,
    scheduling_style: schedulingStyle,
    fixed_days: Array.isArray(rhythm.fixed_days) ? rhythm.fixed_days : null,
    preferred_days: Array.isArray(rhythm.preferred_days) ? rhythm.preferred_days : null,
    fixed_dates: Array.isArray(rhythm.fixed_dates) ? rhythm.fixed_dates : null,
    target_frequency_count: Number.isFinite(Number(rhythm.target_frequency_count))
      ? Number(rhythm.target_frequency_count)
      : null,
    target_frequency_unit: rhythm.target_frequency_unit ?? null,
    preferred_time: preferredTime,
    scheduled_time: rhythm.scheduled_time ?? null,
    estimated_minutes: Number.isFinite(estimated) && estimated > 0 ? Math.min(estimated, 480) : null,
    auto_surface: rhythm.auto_surface !== false,
    needs_breakdown: rhythm.needs_breakdown === true,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(confidence, 1)) : 0.75,
  };
}

function normalizeNaturalRoute(data) {
  const tasks = Array.isArray(data?.tasks)
    ? data.tasks
        .filter((task) => String(task?.title ?? '').trim())
        .map(normalizeBrainDumpTask)
    : [];
  const rhythms = Array.isArray(data?.rhythms)
    ? data.rhythms.map(normalizeAiRhythm).filter(Boolean)
    : [];

  return {
    input_type: data?.input_type ?? 'unknown',
    needs_clarification: data?.needs_clarification === true,
    suggested_destination: data?.suggested_destination ?? null,
    message: data?.message ?? null,
    tasks,
    rhythms,
    nudges: Array.isArray(data?.nudges) ? data.nudges : [],
    suggested_alternative: data?.suggested_alternative ?? null,
    confidence: data?.confidence ?? null,
    used_ai: true,
  };
}

function dueDateFromHint(hint) {
  const normalized = String(hint ?? '').toLowerCase();
  if (!normalized) return null;

  const date = new Date();
  if (normalized.includes('tomorrow')) {
    date.setDate(date.getDate() + 1);
  } else if (normalized.includes('this week')) {
    date.setDate(date.getDate() + 7);
  } else if (!normalized.includes('today')) {
    const iso = normalized.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    if (!iso) return null;
    const parsed = new Date(`${iso}T23:59:59`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  date.setHours(23, 59, 59, 999);
  return date.toISOString();
}

export async function analyzeBrainDumpWithClaude(text, options = {}) {
  try {
    const sanitized = sanitizeUserPromptInput(text, 5000);
    if (sanitized.text.length < 2) {
      trackEvent('ai_request_invalid', { feature: 'brain_dump_ai' });
      return {
        ok: false,
        reasonType: 'invalid_input',
        message: getFriendlyErrorMessage('invalid_input'),
        tasks: [],
      };
    }
    const functionName = 'ai-brain-dump';
    if (sanitized.riskFlags.length > 0) {
      trackEvent('ai_prompt_risk_flagged', {
        feature: 'brain_dump_ai',
        risk_flags: sanitized.riskFlags,
      });
    }
    if (__DEV__) {
      if (__DEV__) console.log('[brain-dump] invoking function', { functionName });
      if (__DEV__) console.log('[aiClient] calling ai-brain-dump', {
        premium: options.isPremium === true,
        textLength: sanitized.text.length,
      });
    }

    const request = supabase.functions.invoke(functionName, {
      body: {
        text: sanitized.text,
        user_id: options.userId,
        is_premium: options.isPremium === true,
      },
    });

    const { data, error } = await withTimeout(request, AI_TIMEOUT_MS, 'ai_timeout');

    if (__DEV__) {
      if (__DEV__) console.log('[brain-dump] invoke returned', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorMessage: error?.message || null,
      });
      if (__DEV__) console.log('[aiClient] ai-brain-dump response', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorType: data?.error_type ?? data?.reason_type ?? null,
        inputType: data?.input_type ?? null,
        taskCount: Array.isArray(data?.tasks) ? data.tasks.length : null,
        rhythmCount: Array.isArray(data?.rhythms) ? data.rhythms.length : 0,
      });
    }

    if (error) {
      if (__DEV__) {
        console.warn('[aiClient] ai-brain-dump function error', error?.message ?? error);
      }
      throw error;
    }

    if (!data?.ok && data?.success !== true) {
      if ((data?.error_type ?? data?.reason_type) === 'rate_limited') {
        trackEvent('ai_request_rate_limited', { feature: 'brain_dump_ai' });
      }
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'ai_unavailable',
        message: getFriendlyErrorMessage(data?.error_type ?? data?.reason_type ?? 'ai_unavailable'),
        tasks: [],
      };
    }

    const tasks = Array.isArray(data.tasks)
      ? data.tasks
          .filter((task) => String(task?.title ?? '').trim())
          .map(normalizeBrainDumpTask)
      : [];
    const rhythms = Array.isArray(data.rhythms)
      ? data.rhythms.map(normalizeAiRhythm).filter(Boolean)
      : [];
    trackEvent('ai_request_allowed', { feature: 'brain_dump_ai' });

    return {
      ok: true,
      input_type: data.input_type ?? (tasks.length > 0 || rhythms.length > 0 ? 'mixed' : 'too_vague'),
      canExtractTasks: data.can_extract_tasks === true && tasks.length > 0,
      reason: data.reason ?? null,
      tasks,
      rhythms,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai-client] brain dump AI failed:', error?.message ?? error);
    }

    return {
      ok: false,
      reasonType: friendlyReason(error),
      message: getFriendlyErrorMessage(friendlyReason(error)),
      tasks: [],
    };
  }
}

function normalizeBreakdownSteps(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((step) => String(step ?? '').trim())
    .filter(Boolean)
    .slice(0, 7);
}

export async function getBreakdownWithClaude(task, userProfile = {}, options = {}) {
  try {
    const sanitizedTitle = sanitizeUserPromptInput(task?.title, 500);
    if (sanitizedTitle.text.length < 2) {
      trackEvent('ai_request_invalid', { feature: 'breakdown_ai' });
      return {
        ok: false,
        reasonType: 'invalid_input',
        message: getFriendlyErrorMessage('invalid_input'),
        steps: [],
      };
    }
    if (sanitizedTitle.riskFlags.length > 0) {
      trackEvent('ai_prompt_risk_flagged', {
        feature: 'breakdown_ai',
        risk_flags: sanitizedTitle.riskFlags,
      });
    }
    if (__DEV__) {
      if (__DEV__) console.log('[aiClient] calling get-breakdown', {
        premium: options.isPremium === true,
        category: task?.category ?? null,
        difficulty: task?.difficulty ?? null,
      });
    }

    const request = supabase.functions.invoke('get-breakdown', {
      body: {
        task: {
          id: task?.id,
          title: sanitizedTitle.text,
          category: task?.category,
          importance: task?.importance,
          difficulty: task?.difficulty,
          skip_count: task?.skip_count,
          estimated_minutes: task?.estimated_minutes,
          due_date: task?.due_date ?? null,
          due_time: task?.due_time ?? null,
        },
        userProfile: {
          peak_hours: userProfile?.peak_hours,
          most_skipped_category: userProfile?.most_skipped_category,
          skip_rate: userProfile?.skip_rate,
          preferred_step_count: userProfile?.preferred_step_count,
          momentum: userProfile?.momentum ?? userProfile?.momentum_avg,
          current_hour: new Date().getHours(),
          behavioral_profile_summary: userProfile?.behavioral_profile_summary ?? null,
        },
        user_id: options.userId ?? userProfile?.id ?? userProfile?.user_id,
        is_premium: options.isPremium === true,
        variant_type: options.variantType ?? 'default',
        previous_steps: Array.isArray(options.previousSteps) ? options.previousSteps : undefined,
        current_variant_id: options.currentVariantId ?? null,
        exclude_variant_ids: Array.isArray(options.excludeVariantIds)
          ? options.excludeVariantIds
          : [],
        prompt_version: options.promptVersion,
        force_regenerate: options.forceRegenerate === true,
        task_family: options.taskFamily,
        context_bucket: options.contextBucket,
      },
    });

    const { data, error } = await withTimeout(request, AI_TIMEOUT_MS, 'ai_timeout');

    if (__DEV__) {
      if (__DEV__) console.log('[aiClient] get-breakdown response', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorType: data?.error_type ?? data?.reason_type ?? null,
        stepCount: Array.isArray(data?.steps) ? data.steps.length : null,
      });
    }

    if (error) {
      throw error;
    }

    if (!data?.ok && data?.success !== true) {
      if ((data?.error_type ?? data?.reason_type) === 'rate_limited') {
        trackEvent('ai_request_rate_limited', { feature: 'breakdown_ai' });
      }
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'ai_unavailable',
        message: getFriendlyErrorMessage(data?.error_type ?? data?.reason_type ?? 'ai_unavailable'),
        steps: [],
      };
    }

    const steps = normalizeBreakdownSteps(data.steps);
    if (steps.length === 0) {
      return {
        ok: false,
        reasonType: 'empty_steps',
        message: getFriendlyErrorMessage('ai_unavailable'),
        steps: [],
      };
    }

    trackEvent('ai_request_allowed', { feature: 'breakdown_ai' });
    return {
      ok: true,
      steps,
      source: data.source ?? 'ai',
      fallback_used: false,
      confidence: data.confidence ?? null,
      suggested_step_count: data.suggested_step_count ?? steps.length,
      variant_id: data.variant_id ?? data.id ?? null,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai-client] breakdown AI failed:', error?.message ?? error);
    }

    return {
      ok: false,
      reasonType: friendlyReason(error),
      message: getFriendlyErrorMessage(friendlyReason(error)),
      steps: [],
    };
  }
}

export async function parseRhythmWithClaude(text, source = 'rhythm_nlp', options = {}) {
  try {
    const sanitized = sanitizeUserPromptInput(text, 500);
    if (sanitized.text.length < 2) {
      trackEvent('ai_request_invalid', { feature: 'rhythm_ai' });
      return {
        ok: false,
        reasonType: 'invalid_input',
        message: getFriendlyErrorMessage('invalid_input'),
      };
    }
    if (sanitized.riskFlags.length > 0) {
      trackEvent('ai_prompt_risk_flagged', {
        feature: 'rhythm_ai',
        risk_flags: sanitized.riskFlags,
      });
    }
    const detectedSegments = detectRecurringSegments(sanitized.text);
    if (__DEV__) {
      if (__DEV__) console.log('[aiClient] calling parse-rhythm', {
        premium: options.isPremium === true,
        source,
        textLength: sanitized.text.length,
        detectedSegmentCount: detectedSegments.length,
      });
    }

    const request = supabase.functions.invoke('parse-rhythm', {
      body: {
        text: sanitized.text,
        user_id: options.userId,
        is_premium: options.isPremium === true,
        source,
        detected_segments: detectedSegments,
      },
    });

    const { data, error } = await withTimeout(request, AI_TIMEOUT_MS, 'ai_timeout');

    if (__DEV__) {
      if (__DEV__) console.log('[aiClient] parse-rhythm response', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorType: data?.error_type ?? data?.reason_type ?? null,
        taskCount: Array.isArray(data?.tasks) ? data.tasks.length : null,
        rhythmCount: Array.isArray(data?.rhythms) ? data.rhythms.length : null,
      });
    }

    if (error) {
      throw error;
    }

    if (!data?.ok && data?.success !== true) {
      if ((data?.error_type ?? data?.reason_type) === 'rate_limited') {
        trackEvent('ai_request_rate_limited', { feature: 'rhythm_ai' });
      }
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'ai_unavailable',
        message: getFriendlyErrorMessage(data?.error_type ?? data?.reason_type ?? 'ai_unavailable'),
      };
    }

    trackEvent('ai_request_allowed', { feature: 'rhythm_ai' });
    return {
      ok: true,
      result: normalizeNaturalRoute(data),
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai-client] rhythm AI failed:', error?.message ?? error);
    }

    return {
      ok: false,
      reasonType: friendlyReason(error),
      message: getFriendlyErrorMessage(friendlyReason(error)),
    };
  }
}

export async function analyzeAttachmentWithClaude() {
  return {
    ok: false,
    reasonType: 'use_attachment_dump_helper',
    message: "Attachment analysis isn't available right now.",
  };
}

export async function transcribeVoiceDump() {
  // TODO: Voice transcription should use a dedicated Supabase Edge Function.
  return { ok: false, reasonType: 'not_implemented', message: "Voice transcription isn't connected yet." };
}
