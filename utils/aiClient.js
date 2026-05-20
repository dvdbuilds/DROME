import { supabase } from './supabase';

const AI_TIMEOUT_MS = 12000;

function timeout(ms) {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error('timeout')), ms);
  });
}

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
    if (__DEV__) {
      console.log('[aiClient] calling ai-brain-dump', {
        premium: options.isPremium === true,
        textLength: String(text ?? '').length,
      });
    }

    const request = supabase.functions.invoke('ai-brain-dump', {
      body: {
        text,
        user_id: options.userId,
        is_premium: options.isPremium === true,
      },
    });

    const { data, error } = await Promise.race([request, timeout(AI_TIMEOUT_MS)]);

    if (__DEV__) {
      console.log('[aiClient] ai-brain-dump response', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorType: data?.error_type ?? data?.reason_type ?? null,
        taskCount: Array.isArray(data?.tasks) ? data.tasks.length : null,
      });
    }

    if (error) {
      if (__DEV__) {
        console.warn('[aiClient] ai-brain-dump function error', error?.message ?? error);
      }
      throw error;
    }

    if (!data?.ok && data?.success !== true) {
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'ai_unavailable',
        message: data?.message ?? 'AI extraction is unavailable right now.',
        tasks: [],
      };
    }

    const tasks = Array.isArray(data.tasks)
      ? data.tasks
          .filter((task) => String(task?.title ?? '').trim())
          .map(normalizeBrainDumpTask)
      : [];

    return {
      ok: true,
      canExtractTasks: data.can_extract_tasks === true && tasks.length > 0,
      reason: data.reason ?? null,
      tasks,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai-client] brain dump AI failed:', error?.message ?? error);
    }

    return {
      ok: false,
      reasonType: friendlyReason(error),
      message: 'AI extraction is unavailable right now.',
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
    if (__DEV__) {
      console.log('[aiClient] calling get-breakdown', {
        premium: options.isPremium === true,
        category: task?.category ?? null,
        difficulty: task?.difficulty ?? null,
      });
    }

    const request = supabase.functions.invoke('get-breakdown', {
      body: {
        task: {
          id: task?.id,
          title: task?.title,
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

    const { data, error } = await Promise.race([request, timeout(AI_TIMEOUT_MS)]);

    if (__DEV__) {
      console.log('[aiClient] get-breakdown response', {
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
      return {
        ok: false,
        reasonType: data?.error_type ?? data?.reason_type ?? 'ai_unavailable',
        message: data?.message ?? 'AI breakdown is unavailable right now.',
        steps: [],
      };
    }

    const steps = normalizeBreakdownSteps(data.steps);
    if (steps.length === 0) {
      return {
        ok: false,
        reasonType: 'empty_steps',
        message: 'AI breakdown is unavailable right now.',
        steps: [],
      };
    }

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
      message: 'AI breakdown is unavailable right now.',
      steps: [],
    };
  }
}

export async function parseRhythmWithClaude() {
  // TODO: Route natural-language rhythm parsing through a Supabase Edge Function.
  return { ok: false, reasonType: 'not_implemented', message: 'AI rhythm parsing is not connected yet.' };
}

export async function analyzeAttachmentWithClaude() {
  // TODO: Route attachment analysis through analyze-attachment-dump Edge Function.
  return { ok: false, reasonType: 'not_implemented', message: "Attachment analysis isn't connected yet." };
}

export async function transcribeVoiceDump() {
  // TODO: Voice transcription should use a dedicated Supabase Edge Function.
  return { ok: false, reasonType: 'not_implemented', message: "Voice transcription isn't connected yet." };
}
