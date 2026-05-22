import { trackEvent } from './analytics';
import { extractTaskDrafts } from './brainDump';
import { parseRhythmWithClaude } from './aiClient';
import {
  detectRecurringSegments,
  parseRhythmTextRuleBased,
} from './rhythmParser';

const VALID_TYPES = new Set([
  'one_time_task',
  'recurring_rhythm',
  'mixed',
  'multi_item_dump',
  'nudge',
  'too_vague',
  'unknown',
]);

function countRecurrenceMarkers(text) {
  const matches = String(text ?? '').toLowerCase().match(
    /\b(?:every\s+(?:morning|afternoon|evening|night|day|week|month|year|weekdays?|weekends?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly|monthly|yearly|(?:\d+|once|twice|one|two|three|four|five|six|seven)\s+times?\s+a\s+(?:week|month))\b/g,
  );
  return matches?.length ?? 0;
}

function titleLooksMerged(title, originalText) {
  const normalizedTitle = String(title ?? '').toLowerCase();
  const normalizedOriginal = String(originalText ?? '').toLowerCase();
  const actionWords = [
    'workout',
    'gym',
    'read',
    'journal',
    'study',
    'clean',
    'write',
    'call',
    'email',
    'buy',
    'run',
    'walk',
    'meditate',
  ];
  const hits = actionWords.filter(
    (word) =>
      new RegExp(`\\b${word}\\b`).test(normalizedTitle) &&
      new RegExp(`\\b${word}\\b`).test(normalizedOriginal),
  );
  return hits.length >= 2;
}

export function validateAndRepairNaturalInputResult(originalText, parsedResult, source) {
  const segments = detectRecurringSegments(originalText);
  const markerCount = countRecurrenceMarkers(originalText);
  const rhythms = Array.isArray(parsedResult?.rhythms) ? parsedResult.rhythms : [];
  const suspiciousMergedRhythm =
    markerCount >= 2 &&
    (rhythms.length < segments.length ||
      rhythms.some((rhythm) => titleLooksMerged(rhythm.title, originalText)) ||
      (rhythms.length === 1 &&
        rhythms[0]?.preferred_time &&
        rhythms[0].preferred_time !== 'anytime' &&
        Array.isArray(rhythms[0]?.fixed_days) &&
        rhythms[0].fixed_days.length > 0));

  if (!suspiciousMergedRhythm) {
    return {
      ...parsedResult,
      repair_used: parsedResult?.repair_used === true,
      detected_segment_count: segments.length,
      recurrence_marker_count: markerCount,
    };
  }

  const repaired = parseRhythmTextRuleBased(originalText);
  if ((repaired.rhythms?.length ?? 0) >= Math.max(2, segments.length)) {
    return {
      ...repaired,
      used_ai: false,
      fallback_used: parsedResult?.used_ai === true || parsedResult?.fallback_used === true,
      repair_used: true,
      detected_segment_count: segments.length,
      recurrence_marker_count: markerCount,
      message: source === 'brain_dump'
        ? 'I found multiple repeating items. Review them before saving.'
        : 'I found multiple repeating items. Review them before saving.',
    };
  }

  return {
    ...parsedResult,
    repair_used: true,
    detected_segment_count: segments.length,
    recurrence_marker_count: markerCount,
    message: 'I found multiple repeating items. Review them before saving.',
  };
}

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
    repair_used: result?.repair_used === true,
    detected_segment_count: result?.detected_segment_count ?? 0,
    recurrence_marker_count: result?.recurrence_marker_count ?? 0,
  };

  trackEvent('natural_input_routed', {
    source,
    input_type: routed.input_type,
    task_count: routed.tasks.length,
    rhythm_count: routed.rhythms.length,
    suggested_destination: routed.suggested_destination,
    used_ai: routed.used_ai,
    repair_used: routed.repair_used,
    detected_segment_count: routed.detected_segment_count,
    recurrence_marker_count: routed.recurrence_marker_count,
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
      const guarded = validateAndRepairNaturalInputResult(trimmed, mergeRuleFallback(trimmed, ai.result), source);
      return safeRoute(guarded, source, true);
    }

    if (__DEV__) {
      console.log('[natural-input] Claude route failed; using rules', {
        source,
        reasonType: ai.reasonType,
        textLength: trimmed.length,
      });
    }
  }

  const fallback = validateAndRepairNaturalInputResult(trimmed, parseRhythmTextRuleBased(trimmed), source);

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
