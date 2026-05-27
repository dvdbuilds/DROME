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
  'pick',
]);

const VAGUE_ONLY = new Set([
  'stuff',
  'things',
  'life',
  'school',
  'work',
  'everything',
  'idk',
  'help',
  'productivity',
]);

function normalizeText(text) {
  return String(text ?? '')
    .replace(/[^\S\r\n]+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\w\s,';&-]/g, '')
    .trim();
}

function wordsFor(text) {
  return normalizeText(text).toLowerCase().split(/\s+/).filter(Boolean);
}

function isSimpleActionPhrase(text) {
  const words = wordsFor(text);
  if (words.length === 1 && VAGUE_ONLY.has(words[0])) return false;
  if (words.length === 1) return SIMPLE_ACTION_WORDS.has(words[0]);
  return words.length <= 8 && SIMPLE_ACTION_WORDS.has(words[0]);
}

function hasSafeSeparators(text) {
  return /[\n;,]/.test(String(text ?? ''));
}

function withOfflineSource(tasks) {
  return tasks.map((task, index) => ({
    ...task,
    id: task.id ?? `offline-draft-${Date.now()}-${index}`,
    source: 'brain_dump_offline_fallback',
  }));
}

export function createOfflineTaskDrafts(text) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return { tasks: [], fallbackType: 'empty' };
  }

  const canUseBroadFallback = hasSafeSeparators(normalized) || isSimpleActionPhrase(normalized);
  if (!canUseBroadFallback) {
    return { tasks: [], fallbackType: 'empty' };
  }

  const tasks = withOfflineSource(extractTaskDrafts(normalized)).slice(0, 8);
  return {
    tasks,
    fallbackType: tasks.length > 0 ? 'task' : 'empty',
  };
}

export function classifyOfflineBreakdownTask(taskTitle) {
  const text = String(taskTitle ?? '').toLowerCase();
  if (/\b(study|read|review|revise|learn|chapter|notes|exam|research)\b/.test(text)) {
    return 'study';
  }
  if (/\b(clean|organize|tidy|declutter|laundry|dishes|room)\b/.test(text)) {
    return 'clean';
  }
  if (/\b(buy|errand|shop|store|pick up|get|collect|drop off|grocer|market)\b/.test(text)) {
    return 'errand';
  }
  return 'general';
}

export function createOfflineBreakdown(task) {
  const category = classifyOfflineBreakdownTask(task?.title ?? task);

  if (category === 'study') {
    return [
      'Open the material.',
      'Read the first section.',
      'Write 3 quick notes.',
      'Continue for 10 minutes.',
    ];
  }

  if (category === 'clean') {
    return [
      'Clear one small area.',
      'Put obvious items where they belong.',
      'Remove trash or clutter.',
      'Stop after 10 minutes or continue.',
    ];
  }

  if (category === 'errand') {
    return [
      'Confirm what you need.',
      'Check where to get it.',
      'Do the smallest next step.',
      'Mark it done when handled.',
    ];
  }

  return [
    'Open what you need.',
    'Do the smallest visible part.',
    'Continue for 10 minutes.',
    'Mark progress in DROME.',
  ];
}

export function getOfflineBrainDumpMessage({ premium } = {}) {
  return premium
    ? "You're offline, so DROME used a local fallback. AI sorting will be available when you reconnect."
    : "You're offline, so DROME used a local fallback.";
}

export function getOfflineBrainDumpEmptyMessage() {
  return "DROME couldn't confidently pull out a task offline. Try writing one clear action like 'study chapter 3'.";
}

export function getOfflineBreakdownMessage({ premium } = {}) {
  return premium
    ? "You're offline, so DROME made a simple starter breakdown. AI breakdowns will be available when you reconnect."
    : "You're offline, so DROME made a simple starter breakdown.";
}

export function getAiUnavailableBreakdownMessage() {
  return 'AI is unavailable right now, so DROME made a simple starter breakdown.';
}
