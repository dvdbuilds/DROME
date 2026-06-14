import AsyncStorage from '@react-native-async-storage/async-storage';

import { normalizeQuickCapturePayload } from './quickCapture';

export const EXTERNAL_INTAKE_PENDING_KEY = 'drome_external_intake_pending_v1';
export const EXTERNAL_INTAKE_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_EXTERNAL_INTAKE_TEXT_LENGTH = 2500;

const ACTION_VERBS = [
  'buy',
  'call',
  'submit',
  'read',
  'pay',
  'revise',
  'send',
  'check',
  'go',
  'finish',
  'study',
  'prepare',
  'clean',
  'email',
  'book',
  'pick up',
  'print',
  'renew',
];

function textPreview(text) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  return normalized.length > 80 ? `${normalized.slice(0, 80)}...` : normalized;
}

function payloadLogMeta(payload = {}) {
  const text = String(payload.text ?? '');
  return {
    source: payload.source ?? null,
    textLength: text.length,
    lineCount: text.split(/\n+/).filter((line) => line.trim()).length,
    hadUrl: Boolean(payload.url),
    hasFile: Boolean(payload.hasFile),
    fileTextExtracted: payload.fileTextExtracted === true,
    fileExtension: payload.fileName ? String(payload.fileName).split('.').pop()?.toLowerCase() ?? null : null,
    mimeType: payload.mimeType ?? null,
    fileSize: payload.fileSize ?? null,
    truncated: payload.truncated === true,
  };
}

function countMatches(text, patterns = []) {
  return patterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
}

function countActionVerbs(text) {
  const lower = String(text ?? '').toLowerCase();
  return ACTION_VERBS.reduce((count, verb) => {
    const pattern = new RegExp(`\\b${verb.replace(/\s+/g, '\\s+')}\\b`, 'g');
    return count + (lower.match(pattern)?.length ?? 0);
  }, 0);
}

export function isListLikeLine(line) {
  const value = String(line ?? '').trim();
  if (!value) return false;

  return (
    /^[-*]\s+/.test(value) ||
    /^[\u2022\u25E6\u25AA\u25AB\u25A0\u25A1\u2023\u25B6\u25B8\u25C1\u25BA]\s+/.test(value) ||
    /^[\u2192\u279C\u27A4\u2794]\s+/.test(value) ||
    /^[\u2713\u2714\u2705\u2611\u2610]\s+/.test(value) ||
    /^\d+\s*([.)-])\s+/.test(value) ||
    /^[a-zA-Z]\s*[.)]\s+/.test(value) ||
    /^[ivxlcdmIVXLCDM]+\s*[.)]\s+/.test(value) ||
    /^\[[ xX]\]\s+/.test(value)
  );
}

function isLikelySingleUrlShare(payload = {}) {
  const text = String(payload.text ?? '').trim();
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (payload.url && lines.length <= 2) return true;
  return lines.length === 1 && /^https?:\/\/\S+$/i.test(lines[0]);
}

export function classifyExternalCapturePayload(payloadInput = {}) {
  const payload = normalizeQuickCapturePayload(payloadInput, {
    source: payloadInput?.source ?? 'share',
    maxLength: MAX_EXTERNAL_INTAKE_TEXT_LENGTH,
  });
  const text = String(payload.text ?? '').trim();
  const lower = text.toLowerCase();
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const words = text.split(/\s+/).filter(Boolean);
  const reasons = [];
  let score = 0;

  if (payload.hasFile && payload.fileTextExtracted !== true && !text) {
    return {
      route: 'brain_dump',
      confidence: 0.85,
      reasons: ['unsupported_file'],
      score: 5,
    };
  }

  if (!text) {
    return { route: 'quick_capture', confidence: 0.4, reasons: ['empty_payload'], score: 0 };
  }

  if (payload.fileTextExtracted === true) {
    reasons.push('file_text_extracted');
  }

  if (lines.length >= 2 && !isLikelySingleUrlShare(payload)) {
    score += Math.min(5, lines.length);
    reasons.push('multiple_lines');
  }

  if (lines.some(isListLikeLine)) {
    score += 4;
    reasons.push('list_structure');
  }

  if (words.length >= 30) {
    score += 3;
    reasons.push('long_text');
  } else if (words.length <= 12 && lines.length <= 1) {
    score -= 2;
    reasons.push('short_single_line');
  }

  const connectorCount = countMatches(lower, [
    /\band\b/,
    /\balso\b/,
    /\bthen\b/,
    /\bplus\b/,
    /\bremember to\b/,
  ]);
  if (connectorCount >= 2 || lower.includes('remember to')) {
    score += connectorCount >= 2 ? 3 : 2;
    reasons.push('multiple_action_markers');
  }

  const dateTimeMentions = countMatches(lower, [
    /\btoday\b/,
    /\btomorrow\b/,
    /\btonight\b/,
    /\bmonday\b/,
    /\btuesday\b/,
    /\bwednesday\b/,
    /\bthursday\b/,
    /\bfriday\b/,
    /\bsaturday\b/,
    /\bsunday\b/,
    /\b\d{1,2}(:\d{2})?\s?(am|pm)\b/,
  ]);
  if (dateTimeMentions >= 2) {
    score += 2;
    reasons.push('multiple_time_mentions');
  }

  const commaPhrases = text.split(/[;,]/).map((part) => part.trim()).filter(Boolean);
  if (commaPhrases.length >= 3 && countActionVerbs(text) >= 2) {
    score += 3;
    reasons.push('separated_task_phrases');
  }

  const verbCount = countActionVerbs(text);
  if (verbCount >= 3) {
    score += 3;
    reasons.push('multiple_action_verbs');
  } else if (verbCount === 1) {
    score -= 1;
    reasons.push('single_action_verb');
  }

  if (isLikelySingleUrlShare(payload)) {
    score -= 4;
    reasons.push('single_url_share');
  }

  const route = score >= 3 ? 'brain_dump' : 'quick_capture';
  const confidence = Math.min(0.95, Math.max(0.45, 0.55 + Math.abs(score) * 0.07));

  if (__DEV__) {
    console.log('[external-intake] classified', {
      route,
      score,
      confidence,
      reasons,
      ...payloadLogMeta(payload),
    });
  }

  return { route, confidence, reasons, score };
}

/**
 * @param {unknown} payloadInput
 * @param {{ route: string, confidence?: number, reasons?: string[], score?: number } | undefined} classificationInput
 */
export async function setPendingExternalIntake(payloadInput, classificationInput = undefined) {
  const payload = normalizeQuickCapturePayload(payloadInput, {
    source: payloadInput?.source ?? 'share',
    maxLength: MAX_EXTERNAL_INTAKE_TEXT_LENGTH,
  });
  const classification = classificationInput ?? classifyExternalCapturePayload(payload);
  const pending = {
    payload,
    classification,
    route: classification.route,
    savedAt: new Date().toISOString(),
    handledAt: null,
  };
  await AsyncStorage.setItem(EXTERNAL_INTAKE_PENDING_KEY, JSON.stringify(pending));
  if (__DEV__) {
    console.log('[external-intake] pending intake saved', {
      route: pending.route,
      reasons: classification.reasons,
      ...payloadLogMeta(payload),
    });
  }
  return pending;
}

export async function getPendingExternalIntake() {
  const raw = await AsyncStorage.getItem(EXTERNAL_INTAKE_PENDING_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (isPendingExternalIntakeExpired(parsed)) {
      await clearPendingExternalIntake();
      if (__DEV__) {
        console.log('[external-intake] expired pending intake cleared', {
          route: parsed?.route ?? null,
          source: parsed?.payload?.source ?? null,
        });
      }
      return null;
    }
    return {
      ...parsed,
      handledAt: parsed.handledAt ?? null,
      payload: normalizeQuickCapturePayload(parsed.payload ?? {}, {
        source: parsed.payload?.source ?? 'share',
        maxLength: MAX_EXTERNAL_INTAKE_TEXT_LENGTH,
      }),
    };
  } catch {
    await clearPendingExternalIntake().catch(() => {});
    return null;
  }
}

export function isPendingExternalIntakeExpired(pending) {
  const savedAt = new Date(pending?.savedAt ?? 0).getTime();
  if (!Number.isFinite(savedAt) || savedAt <= 0) return true;
  return Date.now() - savedAt > EXTERNAL_INTAKE_TTL_MS;
}

export async function markPendingExternalIntakeHandled() {
  const pending = await getPendingExternalIntake();
  if (!pending || pending.handledAt) return pending;

  const nextPending = {
    ...pending,
    handledAt: new Date().toISOString(),
  };
  await AsyncStorage.setItem(EXTERNAL_INTAKE_PENDING_KEY, JSON.stringify(nextPending));
  if (__DEV__) {
    console.log('[external-intake] pending route marked handled', {
      route: nextPending.route,
      source: nextPending.payload?.source ?? null,
    });
  }
  return nextPending;
}

export async function clearPendingExternalIntake() {
  await AsyncStorage.removeItem(EXTERNAL_INTAKE_PENDING_KEY);
}

export function externalIntakePreview(text) {
  return textPreview(text);
}
