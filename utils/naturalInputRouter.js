import { trackEvent } from './analytics';
import { extractTaskDrafts } from './brainDump';
import { analyzeBrainDumpWithClaude, parseRhythmWithClaude } from './aiClient';
import { getFriendlyErrorMessage } from './errorMessages';
import {
  detectRecurringSegments,
  parseRhythmTextRuleBased,
} from './rhythmParser';

const VALID_TYPES = new Set([
  'one_time_task',
  'recurring_rhythm',
  'tasks',
  'rhythms',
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
  if (inputType === 'recurring_rhythm' || inputType === 'rhythms') return 'rhythms';
  if (inputType === 'one_time_task' || inputType === 'multi_item_dump' || inputType === 'tasks') return 'tasks';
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

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function taskFallbackText(text) {
  const segments = detectRecurringSegments(text);
  if (segments.length === 0) {
    return text;
  }

  return segments
    .reduce(
      (remaining, segment) => remaining.replace(new RegExp(`\\b${escapeRegex(segment)}\\b`, 'gi'), ' '),
      String(text ?? ''),
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function mergeBrainDumpTaskFallback(text, result = {}) {
  const fallbackText = taskFallbackText(text);
  const fallbackWordCount = String(fallbackText ?? '').trim().split(/\s+/).filter(Boolean).length;
  const fallbackTasks = fallbackWordCount <= 8 ? extractTaskDrafts(fallbackText) : [];
  if (fallbackTasks.length !== 1) {
    return result;
  }

  const tasks = Array.isArray(result.tasks) ? result.tasks : [];
  const existing = new Set(
    tasks
      .map((task) =>
        String(task?.title ?? '')
          .trim()
          .toLowerCase()
          .replace(/\s+/g, ' '),
      )
      .filter(Boolean),
  );
  const mergedTasks = [
    ...tasks,
    ...fallbackTasks.filter((task) => {
      const key = String(task?.title ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (!key || existing.has(key)) return false;
      existing.add(key);
      return true;
    }),
  ];

  if (mergedTasks.length === tasks.length) {
    return result;
  }

  if (__DEV__ && tasks.length === 0) {
    if (__DEV__) console.log('[brain-dump] fallback task created', { reason: 'simple_action_phrase' });
  }

  const rhythms = Array.isArray(result.rhythms) ? result.rhythms : [];
  return {
    ...result,
    input_type: rhythms.length > 0 ? 'mixed' : mergedTasks.length > 1 ? 'multi_item_dump' : 'one_time_task',
    tasks: mergedTasks,
    needs_clarification: false,
    suggested_destination: rhythms.length > 0 ? 'brain_dump' : 'tasks',
    message: rhythms.length > 0 ? 'I found both tasks and rhythms.' : null,
    confidence: Math.max(Number(result.confidence ?? 0), 0.7),
  };
}

function mergeBrainDumpAiResult(text, aiResult = {}) {
  const ruleResult = parseRhythmTextRuleBased(text);
  const aiTasks = Array.isArray(aiResult.tasks) ? aiResult.tasks : [];
  const aiRhythms = Array.isArray(aiResult.rhythms) ? aiResult.rhythms : [];
  const ruleRhythms = Array.isArray(ruleResult.rhythms) ? ruleResult.rhythms : [];
  const rhythms = aiRhythms.length > 0 ? aiRhythms : ruleRhythms;
  const hasTasks = aiTasks.length > 0;
  const hasRhythms = rhythms.length > 0;

  if (__DEV__) {
    if (__DEV__) console.log('[brain-dump] ai result used', {
      taskCount: aiTasks.length,
      rhythmCount: aiRhythms.length,
      ruleRhythmCount: ruleRhythms.length,
      inputType: aiResult.input_type ?? null,
    });
  }

  const base = {
    ...aiResult,
    tasks: aiTasks,
    rhythms,
    input_type:
      hasTasks && hasRhythms
        ? 'mixed'
        : hasTasks
          ? 'one_time_task'
          : hasRhythms
            ? 'recurring_rhythm'
            : aiResult.input_type === 'too_vague'
            ? 'too_vague'
            : aiResult.input_type ?? ruleResult.input_type,
    suggested_destination: hasTasks && hasRhythms
      ? 'brain_dump'
      : hasRhythms
        ? 'rhythms'
        : hasTasks
          ? 'tasks'
          : aiResult.suggested_destination ?? ruleResult.suggested_destination,
    message: hasTasks && hasRhythms ? 'I found both tasks and rhythms.' : aiResult.message ?? ruleResult.message,
  };

  return base;
}

export async function routeNaturalInput(text, source, options = {}) {
  const trimmed = String(text ?? '').trim();
  let aiFailureMessage = null;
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
  if (__DEV__) {
    if (__DEV__) console.log('[brain-dump] selected parser', {
      parserName: source === 'brain_dump' && shouldTryAi ? 'ai-brain-dump' : shouldTryAi ? 'parse-rhythm' : 'rules',
      useAI: shouldTryAi,
      premium: options.isPremium === true,
    });
  }

  if (source === 'brain_dump' && shouldTryAi) {
    const ai = await analyzeBrainDumpWithClaude(trimmed, {
      userId: options.userId,
      isPremium: true,
    });

    if (ai.ok) {
      const merged = mergeBrainDumpAiResult(trimmed, ai);
      const guarded = validateAndRepairNaturalInputResult(trimmed, merged, source);
      return safeRoute(guarded, source, true);
    }

    if (__DEV__) {
      if (__DEV__) console.log('[brain-dump] ai-brain-dump failed; using local fallback', {
        reasonType: ai.reasonType,
        textLength: trimmed.length,
      });
    }
    aiFailureMessage = ai.reasonType === 'rate_limited'
      ? "You've reached today's AI limit. DROME used a local fallback."
      : ai.message ?? getFriendlyErrorMessage('ai_unavailable');
  }

  if (shouldTryAi && source !== 'brain_dump') {
    const ai = await parseRhythmWithClaude(trimmed, source, {
      userId: options.userId,
      isPremium: true,
    });

    if (ai.ok) {
      const guarded = validateAndRepairNaturalInputResult(trimmed, mergeRuleFallback(trimmed, ai.result), source);
      return safeRoute(guarded, source, true);
    }

    if (__DEV__) {
      if (__DEV__) console.log('[natural-input] Claude route failed; using rules', {
        source,
        reasonType: ai.reasonType,
        textLength: trimmed.length,
      });
    }
  }

  const parsedFallback = parseRhythmTextRuleBased(trimmed);
  const fallback = validateAndRepairNaturalInputResult(
    trimmed,
    source === 'brain_dump' ? mergeBrainDumpTaskFallback(trimmed, parsedFallback) : parsedFallback,
    source,
  );
  if (source === 'brain_dump' && aiFailureMessage && fallback.input_type !== 'too_vague') {
    return safeRoute(
      {
        ...fallback,
        message: aiFailureMessage,
        fallback_used: true,
      },
      source,
      false,
    );
  }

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
          message: aiFailureMessage,
          confidence: 0.7,
          fallback_used: Boolean(aiFailureMessage),
        },
        source,
        false,
      );
    }
  }

  return safeRoute(aiFailureMessage ? { ...fallback, message: aiFailureMessage, fallback_used: true } : fallback, source, false);
}
