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

export async function getBreakdownWithClaude() {
  // TODO: Route premium breakdown generation through a Supabase Edge Function.
  return { ok: false, reasonType: 'not_implemented', message: 'AI breakdown is not connected yet.' };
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
