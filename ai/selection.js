import { supabase } from '@/utils/supabase';
import { selectNextTask } from '@/utils/taskManager';
import { getDurationFitScore } from '@/utils/duration';

const EDGE_TIMEOUT_MS = 5000;

export const CLAUDE_SELECTION_PROMPT_TEMPLATE = `You are a behavioral execution assistant. A user has skipped [consecutive_skips] tasks in a row.

Their behavioral profile:

* Peak hours: [peak_hours] (current hour: [current_hour])
* Category skip rates: [category_skip_rates]
* Current momentum: [momentum]/100
* Average session length: [avg_session_minutes] minutes
* Session has been running: [session_minutes] minutes
* Preferred step count: [preferred_step_count]

Available tasks (JSON):
[tasks_json]

Select the single best task to surface next. Consider:

* This user's specific resistance patterns
* Time of day vs their peak hours
* Current momentum level
* Whether a full task or just a first step should be shown

Return ONLY JSON: {"task_id": "uuid", "reason": "one sentence", "suggest_breakdown": true/false}`;

function withTimeout(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Smart task selection timed out.')), timeoutMs);
    }),
  ]);
}

function validateSelection(response, tasks) {
  const taskId = response?.task_id;
  const task = tasks.find((item) => item.id === taskId);

  if (!task) {
    return null;
  }

  if (typeof response.reason !== 'string') {
    return null;
  }

  if (typeof response.suggest_breakdown !== 'boolean') {
    return null;
  }

  return {
    task,
    reason: response.reason,
    suggestBreakdown: response.suggest_breakdown,
    source: 'ai',
  };
}

function fallbackSelection(tasks, userProfile, session) {
  const task = selectNextTask(tasks, userProfile, session);
  const durationFit = task
    ? getDurationFitScore(task, {
        userProfile,
        session,
        momentum: session?.momentum,
        consecutiveSkips: session?.consecutiveSkips ?? session?.consecutive_skips,
      })
    : null;
  return task
    ? {
        task,
        reason: durationFit?.reason ?? null,
        suggestBreakdown: Boolean(durationFit?.suggestBreakdown),
        source: 'rules',
      }
    : null;
}

export async function getSmartNextTask(tasks, userProfile = null, session = null) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return null;
  }

  const isPremium =
    session?.isPremium === true ||
    userProfile?.subscription === 'premium' ||
    userProfile?.plan === 'premium' ||
    userProfile?.is_premium === true;
  const isOnline = session?.isOnline === true;
  const consecutiveSkips = session?.consecutiveSkips ?? session?.consecutive_skips ?? 0;

  if (!isPremium || !isOnline || consecutiveSkips < 2) {
    return fallbackSelection(tasks, userProfile, session);
  }

  try {
    const { data, error } = await withTimeout(
      supabase.functions.invoke('smart-task-selection', {
        body: {
          tasks,
          userProfile,
          session,
        },
      }),
      EDGE_TIMEOUT_MS,
    );

    if (error) {
      throw error;
    }

    const validSelection = validateSelection(data, tasks);
    return validSelection ?? fallbackSelection(tasks, userProfile, session);
  } catch (error) {
    if (__DEV__) {
      console.warn('[ai/selection] fallback to rules:', error?.message ?? error);
    }
    return fallbackSelection(tasks, userProfile, session);
  }
}
