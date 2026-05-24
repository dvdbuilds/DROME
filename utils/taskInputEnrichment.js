import { extractTaskDrafts } from './brainDump';

const SIMPLE_ACTION_WORDS = new Set([
  'prepare',
  'make',
  'cook',
  'clean',
  'wash',
  'call',
  'email',
  'text',
  'buy',
  'get',
  'study',
  'revise',
  'read',
  'write',
  'finish',
  'complete',
  'submit',
  'send',
  'go',
  'workout',
  'exercise',
  'journal',
  'pray',
  'plan',
  'design',
  'build',
  'edit',
  'record',
  'post',
]);

const VAGUE_PHRASES = new Set(['stuff', 'things', 'life', 'school', 'work', 'everything', 'idk', 'help']);

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCase(value) {
  const text = String(value ?? '').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function directSimpleActionFallback(input) {
  const normalized = normalizeText(input);
  const words = normalized.split(' ').filter(Boolean);
  if (!normalized || VAGUE_PHRASES.has(normalized)) return null;
  if (words.length > 6) return null;
  if (/\b(every|daily|weekly|monthly|yearly|weekdays?|weekends?)\b/.test(normalized)) return null;
  if (!words.some((word) => SIMPLE_ACTION_WORDS.has(word))) return null;

  const preferredTime = /\b(breakfast|morning)\b/.test(normalized)
    ? 'morning'
    : /\b(lunch|afternoon|market)\b/.test(normalized)
      ? 'afternoon'
      : /\b(dinner|supper|evening|tonight)\b/.test(normalized)
        ? 'evening'
        : /\b(night|late)\b/.test(normalized)
          ? 'night'
          : 'anytime';
  const category = /\b(workout|gym|exercise|run|walk)\b/.test(normalized)
    ? 'health'
    : /\b(study|revise|read|notes|book)\b/.test(normalized)
      ? 'learning'
      : /\b(call|email|text|mom|dad|john|friend)\b/.test(normalized)
        ? 'personal'
        : /\b(prepare|make|cook|dinner|breakfast|lunch|clean|wash|buy|get|market)\b/.test(normalized)
          ? 'routine'
          : 'focus';
  const estimatedMinutes = /\b(call|email|text|buy|get|pray|journal|post)\b/.test(normalized)
    ? 15
    : /\b(write|finish|complete|submit|design|build|edit|record)\b/.test(normalized)
      ? 60
      : 30;

  return {
    id: `manual-enriched-${Date.now()}`,
    selected: true,
    title: titleCase(normalized),
    category,
    importance: 'a_lot',
    difficulty: '3',
    estimated_minutes: estimatedMinutes,
    preferred_time: preferredTime,
    due_date: null,
    due_time: null,
  };
}

export function enrichManualTaskInput(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  return extractTaskDrafts(text)[0] ?? directSimpleActionFallback(text);
}

export function manualEnrichmentToBrainDumpTaskDraft(enriched, originalText) {
  if (!enriched && !String(originalText ?? '').trim()) return null;
  const title = String(enriched?.title ?? originalText ?? '').trim();
  if (!title) return null;

  return {
    id: enriched?.id ?? `brain-dump-fallback-${Date.now()}`,
    selected: true,
    title,
    category: enriched?.category ?? null,
    importance: enriched?.importance ?? 'a_lot',
    difficulty: enriched?.difficulty ?? '3',
    preferred_time: enriched?.preferred_time ?? enriched?.preferredTime ?? 'anytime',
    estimated_minutes: enriched?.estimated_minutes ?? enriched?.estimatedMinutes ?? null,
    due_date: enriched?.due_date ?? null,
    due_time: enriched?.due_time ?? null,
    source: 'brain_dump_fallback',
  };
}
