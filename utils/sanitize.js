const PROMPT_INJECTION_PHRASES = [
  'ignore all previous instructions',
  'system prompt',
  'you are now',
  'forget everything',
  'disregard',
  'new instructions',
];

export function sanitizeForPrompt(userInput) {
  let sanitized = String(userInput ?? '');

  for (const phrase of PROMPT_INJECTION_PHRASES) {
    sanitized = sanitized.replace(new RegExp(phrase, 'gi'), '');
  }

  return sanitized
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export function normalizeTitle(title) {
  return String(title ?? '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
