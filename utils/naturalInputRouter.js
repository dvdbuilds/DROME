import { trackEvent } from './analytics';
import { extractTaskDrafts } from './brainDump';
import { parseRhythmWithClaude } from './aiClient';
import { parseRhythmTextRuleBased } from './rhythmParser';

const VALID_TYPES = new Set([
  'one_time_task',
  'recurring_rhythm',
  'mixed',
  'multi_item_dump',
  'nudge',
  'too_vague',
  'unknown',
]);

function safeRoute(result, source, usedAi = false) {
  const tasks = Array.isArray(result?.tasks) ? result.tasks : [];
  const rhythms = Array.isArray(result?.rhythms) ? result.rhythms : [];
  const nudges = Array.isArray(result?.nudges) ? result.nudges : [];
  let inputType = VALID_TYPES.has(result?.input_type) ? result.input_type : 'unknown';

  if (inputType === 'unknown') {
    if (tasks.length > 0 && rhythms.length > 0) inputType = 'mixed';
    else if (rhythms.length > 0) inputType = 'recurring_rhythm';
    else if (tasks.length > 1) inputType = 'multi_item_dump';
    else if (tasks.length === 1) inputType = 'one_time_task';
    else if (nudges.length > 0) inputType = 'nudge';
  }

  const routed = {
    input_type: inputType,
    tasks,
    rhythms,
    nudges,
    needs_clarification: Boolean(result?.needs_clarification),
    suggested_destination: result?.suggested_destination ?? defaultDestination(inputType, source),
    message: result?.message ?? defaultMessage(inputType),
    confidence: clampConfidence(result?.confidence),
    used_ai: usedAi,
    fallback_used: result?.fallback_used === true,
  };

  trackEvent('natural_input_routed', {
    source,
    input_type: routed.input_type,
    task_count: routed.tasks.length,
    rhythm_count: routed.rhythms.length,
    suggested_destination: routed.suggested_destination,
    used_ai: routed.used_ai,
  });

  return routed;
}

function defaultDestination(inputType, source) {
  if (inputType === 'recurring_rhythm') return 'rhythms';
  if (inputType === 'one_time_task' || inputType === 'multi_item_dump') return 'tasks';
  if (inputType === 'mixed') return source === 'rhythm_nlp' ? 'brain_dump' : 'brain_dump';
  if (inputType === 'nudge') return 'nudge';
  return null;
}

function defaultMessage(inputType) {
  if (inputType === 'too_vague') {
    return 'I need one clear action to turn this into something useful.';
  }
  if (inputType === 'nudge') {
    return 'This may work better as a gentle nudge than a rhythm.';
  }
  return null;
}

function clampConfidence(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0.65;
  return Math.max(0, Math.min(parsed, 1));
}

function mergeRuleFallback(text, aiResult) {
  const fallback = parseRhythmTextRuleBased(text);
  if (aiResult?.rhythms?.length || aiResult?.tasks?.length || aiResult?.nudges?.length) {
    return aiResult;
  }
  return fallback;
}

export async function routeNaturalInput(text, source, options = {}) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) {
    return safeRoute(
      {
        input_type: 'too_vague',
        tasks: [],
        rhythms: [],
        nudges: [],
        needs_clarification: true,
        suggested_destination: null,
        message: 'I need one clear action to turn this into something useful.',
        confidence: 0.5,
      },
      source,
      false,
    );
  }

  const shouldTryAi = options.isPremium === true && options.isOnline !== false;
  if (shouldTryAi) {
    const ai = await parseRhythmWithClaude(trimmed, source, {
      userId: options.userId,
      isPremium: true,
    });

    if (ai.ok) {
      return safeRoute(mergeRuleFallback(trimmed, ai.result), source, true);
    }

    if (__DEV__) {
      console.log('[natural-input] Claude route failed; using rules', {
        source,
        reasonType: ai.reasonType,
        textLength: trimmed.length,
      });
    }
  }

  const fallback = parseRhythmTextRuleBased(trimmed);

  if (source === 'brain_dump' && fallback.input_type === 'too_vague') {
    const taskDrafts = extractTaskDrafts(trimmed);
    if (taskDrafts.length > 0) {
      return safeRoute(
        {
          ...fallback,
          input_type: taskDrafts.length > 1 ? 'multi_item_dump' : 'one_time_task',
          tasks: taskDrafts,
          needs_clarification: false,
          suggested_destination: 'tasks',
          message: null,
          confidence: 0.7,
        },
        source,
        false,
      );
    }
  }

  return safeRoute(fallback, source, false);
}
