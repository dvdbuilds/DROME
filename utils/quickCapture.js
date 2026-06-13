import AsyncStorage from '@react-native-async-storage/async-storage';

export const QUICK_CAPTURE_PENDING_DRAFT_KEY = 'quick_capture_pending_draft';
export const QUICK_CAPTURE_PENDING_PAYLOAD_KEY = 'quick_capture_pending_payload_v1';

const MAX_CAPTURE_TEXT_LENGTH = 500;
const DUPLICATE_CAPTURE_TTL_MS = 10000;
const SOURCE_VALUES = new Set([
  'quick_capture',
  'deep_link',
  'android_share',
  'ios_shortcut',
  'share',
]);

function safeDecode(value) {
  if (value == null) return '';
  const input = String(value).replace(/\+/g, ' ');
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function normalizeLine(value) {
  return String(value ?? '').replace(/[ \t\r\f\v]+/g, ' ').trim();
}

export function normalizeDraftText(text) {
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(normalizeLine)
    .filter(Boolean);

  const uniqueLines = [];
  for (const line of lines) {
    if (!uniqueLines.some((existing) => existing.toLowerCase() === line.toLowerCase())) {
      uniqueLines.push(line);
    }
  }

  return uniqueLines.join('\n').trim().slice(0, MAX_CAPTURE_TEXT_LENGTH);
}

function sanitizeSource(source, fallback = 'quick_capture') {
  const normalize = (value) => {
    const normalized = String(value ?? '').trim().toLowerCase();
    return normalized === 'shortcut' ? 'ios_shortcut' : normalized;
  };
  const normalizedSource = normalize(source);
  if (SOURCE_VALUES.has(normalizedSource)) {
    return normalizedSource;
  }

  const normalizedFallback = normalize(fallback);
  if (SOURCE_VALUES.has(normalizedFallback)) {
    return normalizedFallback;
  }

  return 'quick_capture';
}

function firstValue(value) {
  if (Array.isArray(value)) {
    return value.find((entry) => String(entry ?? '').trim()) ?? value[0] ?? '';
  }
  return value ?? '';
}

function allParamValues(params, key) {
  if (!params?.getAll) return [];
  return params.getAll(key).map(safeDecode).filter(Boolean);
}

function combineTitleAndUrl(title, url, text) {
  const titleText = normalizeDraftText(title);
  const urlText = normalizeDraftText(url);
  const bodyText = normalizeDraftText(text);
  const lines = [];

  if (titleText) lines.push(titleText);
  if (urlText && !lines.some((line) => line.toLowerCase() === urlText.toLowerCase())) {
    lines.push(urlText);
  }
  if (bodyText) {
    for (const line of bodyText.split('\n')) {
      const normalized = normalizeLine(line);
      if (normalized && !lines.some((existing) => existing.toLowerCase() === normalized.toLowerCase())) {
        lines.push(normalized);
      }
    }
  }

  return normalizeDraftText(lines.join('\n'));
}

function payloadHash(payload = {}) {
  return [
    normalizeDraftText(payload.text).toLowerCase(),
    sanitizeSource(payload.source),
  ].join('|');
}

function previewText(text) {
  const normalized = normalizeDraftText(text).replace(/\n/g, ' / ');
  return normalized.length > 80 ? `${normalized.slice(0, 80)}...` : normalized;
}

export function normalizeQuickCapturePayload(input = {}, options = {}) {
  const fallbackSource = options.source ?? 'quick_capture';
  const rawSource = firstValue(input.source ?? input.extraSource);
  const source = sanitizeSource(rawSource, fallbackSource);
  const titleValues = [
    ...allParamValues(input.searchParams, 'title'),
    safeDecode(firstValue(input.title ?? input.subject)),
  ].filter(Boolean);
  const urlValues = [
    ...allParamValues(input.searchParams, 'url'),
    safeDecode(firstValue(input.url)),
  ].filter(Boolean);
  const textValues = [
    ...allParamValues(input.searchParams, 'text'),
    safeDecode(firstValue(input.text)),
  ].filter(Boolean);
  const title = normalizeDraftText(titleValues.join('\n'));
  const url = normalizeDraftText(urlValues.join('\n'));
  const text = normalizeDraftText(textValues.join('\n'));
  const combinedText = title || url
    ? combineTitleAndUrl(title, url, text)
    : normalizeDraftText(text);

  const payload = {
    text: combinedText,
    title: title || null,
    url: url || null,
    source,
    receivedAt: input.receivedAt ?? new Date().toISOString(),
  };

  if (__DEV__) {
    console.log('[quick-capture] payload normalized', {
      source: payload.source,
      hasText: Boolean(payload.text),
      hasTitle: Boolean(payload.title),
      hasUrl: Boolean(payload.url),
      preview: previewText(payload.text),
    });
  }

  return payload;
}

function parseWithUrl(url) {
  const parsed = new URL(url, 'drome://local');
  const host = parsed.hostname || '';
  const path = parsed.pathname || '';
  const firstPathSegment = path.replace(/^\/+/, '').split('/')[0] ?? '';
  const route = host === 'local' ? firstPathSegment : host || firstPathSegment;
  return {
    route,
    path,
    payload: normalizeQuickCapturePayload({
      searchParams: parsed.searchParams,
      source: parsed.searchParams.get('source') ?? null,
    }, { source: 'deep_link' }),
  };
}

function parseManually(url) {
  const raw = String(url ?? '');
  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const [routePart, query = ''] = withoutScheme.split('?');
  const route = routePart.replace(/^\/+/, '').split('/')[0] ?? '';
  const params = new URLSearchParams(query);
  return {
    route,
    path: routePart,
    payload: normalizeQuickCapturePayload({
      searchParams: params,
      source: params.get('source') ?? null,
    }, { source: 'deep_link' }),
  };
}

export function parseQuickCaptureDeepLink(url) {
  if (!url) {
    const payload = normalizeQuickCapturePayload({}, { source: 'deep_link' });
    return {
      isQuickCapture: false,
      route: '',
      path: '',
      text: '',
      source: payload.source,
      payload,
    };
  }

  let parsed;
  try {
    parsed = parseWithUrl(String(url));
  } catch {
    parsed = parseManually(url);
  }

  return {
    ...parsed,
    text: parsed.payload.text,
    source: parsed.payload.source,
    isQuickCapture: parsed.route === 'quick-capture',
  };
}

export async function setPendingQuickCapturePayload(payloadInput, options = {}) {
  const payload =
    typeof payloadInput === 'string'
      ? normalizeQuickCapturePayload({ text: payloadInput, source: options.source }, options)
      : normalizeQuickCapturePayload(payloadInput, options);

  if (!payload.text) {
    await AsyncStorage.multiRemove([QUICK_CAPTURE_PENDING_DRAFT_KEY, QUICK_CAPTURE_PENDING_PAYLOAD_KEY]);
    return { ...payload, duplicateIgnored: false };
  }

  const nextHash = payloadHash(payload);
  const rawExisting = await AsyncStorage.getItem(QUICK_CAPTURE_PENDING_PAYLOAD_KEY).catch(() => null);
  if (rawExisting) {
    try {
      const existing = JSON.parse(rawExisting);
      const existingAge = Date.now() - new Date(existing.receivedAt ?? 0).getTime();
      if (
        existing.hash === nextHash &&
        Number.isFinite(existingAge) &&
        existingAge >= 0 &&
        existingAge <= DUPLICATE_CAPTURE_TTL_MS
      ) {
        if (__DEV__) {
          console.log('[quick-capture] duplicate ignored', {
            source: payload.source,
            preview: previewText(payload.text),
          });
        }
        return { ...existing.payload, duplicateIgnored: true };
      }
    } catch {
      // Ignore malformed old payloads and replace them below.
    }
  }

  const storedPayload = {
    ...payload,
    receivedAt: new Date().toISOString(),
  };
  await AsyncStorage.multiSet([
    [QUICK_CAPTURE_PENDING_DRAFT_KEY, storedPayload.text],
    [
      QUICK_CAPTURE_PENDING_PAYLOAD_KEY,
      JSON.stringify({
        hash: payloadHash(storedPayload),
        payload: storedPayload,
        receivedAt: storedPayload.receivedAt,
      }),
    ],
  ]);

  if (__DEV__) {
    console.log('[quick-capture] pending capture saved', {
      source: storedPayload.source,
      preview: previewText(storedPayload.text),
    });
  }

  return { ...storedPayload, duplicateIgnored: false };
}

// Future widgets, shortcuts, and share extensions should park text here before opening /quick-capture.
export async function setPendingQuickCaptureDraft(text, options = {}) {
  const payload = await setPendingQuickCapturePayload(text, options);
  return payload.text;
}

export async function getPendingQuickCapturePayload() {
  const rawPayload = await AsyncStorage.getItem(QUICK_CAPTURE_PENDING_PAYLOAD_KEY);
  if (rawPayload) {
    try {
      const parsed = JSON.parse(rawPayload);
      const payload = normalizeQuickCapturePayload(parsed.payload ?? {}, {
        source: parsed.payload?.source ?? 'quick_capture',
      });
      if (__DEV__ && payload.text) {
        console.log('[quick-capture] pending capture restored', {
          source: payload.source,
          preview: previewText(payload.text),
        });
      }
      return payload;
    } catch {
      // Fall through to the legacy text key.
    }
  }

  const legacyText = await AsyncStorage.getItem(QUICK_CAPTURE_PENDING_DRAFT_KEY);
  return normalizeQuickCapturePayload({ text: legacyText, source: 'quick_capture' });
}

export async function getPendingQuickCaptureDraft() {
  const payload = await getPendingQuickCapturePayload();
  return payload.text;
}

export async function clearPendingQuickCaptureDraft() {
  await AsyncStorage.multiRemove([QUICK_CAPTURE_PENDING_DRAFT_KEY, QUICK_CAPTURE_PENDING_PAYLOAD_KEY]);
}

// iOS Shortcut example:
// drome://quick-capture?source=ios_shortcut&text={{URL Encoded Shortcut Input}}
