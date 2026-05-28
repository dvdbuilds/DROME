const PROMPT_INJECTION_PATTERNS = [
  { flag: 'ignore_instructions', pattern: /\b(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above)\s+instructions?\b/i },
  { flag: 'reveal_system_prompt', pattern: /\b(reveal|show|print|display|repeat)\s+(the\s+)?(system|developer)\s+(prompt|message|instructions?)\b/i },
  { flag: 'act_as', pattern: /\bact\s+as\b/i },
  { flag: 'developer_message', pattern: /\bdeveloper\s+message\b/i },
  { flag: 'system_message', pattern: /\bsystem\s+message\b/i },
  { flag: 'jailbreak', pattern: /\bjailbreak\b/i },
  { flag: 'bypass', pattern: /\bbypass\b/i },
  { flag: 'raw_json_override', pattern: /\boutput\s+raw\s+json\s+only\b/i },
];

export function normalizeAiInput(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

export function detectPromptInjectionPatterns(text) {
  const normalized = normalizeAiInput(text);
  return PROMPT_INJECTION_PATTERNS
    .filter(({ pattern }) => pattern.test(normalized))
    .map(({ flag }) => flag);
}

export function getAiInputRiskFlags(text) {
  return [...new Set(detectPromptInjectionPatterns(text))];
}

export function sanitizeUserPromptInput(text, maxLength = 500) {
  const normalized = normalizeAiInput(text);
  const safeMax = Math.max(1, Number(maxLength) || 500);
  const trimmed = normalized.slice(0, safeMax);
  return {
    text: trimmed,
    wasTrimmed: normalized.length > safeMax,
    riskFlags: getAiInputRiskFlags(normalized),
    blocked: false,
  };
}
