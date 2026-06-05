import AsyncStorage from '@react-native-async-storage/async-storage';

export const QUICK_CAPTURE_PENDING_DRAFT_KEY = 'quick_capture_pending_draft';

function normalizeDraftText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
}

// Future widgets, shortcuts, and share extensions should park text here before opening /quick-capture.
export async function setPendingQuickCaptureDraft(text) {
  const draft = normalizeDraftText(text);
  if (!draft) {
    await AsyncStorage.removeItem(QUICK_CAPTURE_PENDING_DRAFT_KEY);
    return '';
  }
  await AsyncStorage.setItem(QUICK_CAPTURE_PENDING_DRAFT_KEY, draft);
  return draft;
}

export async function getPendingQuickCaptureDraft() {
  return normalizeDraftText(await AsyncStorage.getItem(QUICK_CAPTURE_PENDING_DRAFT_KEY));
}

export async function clearPendingQuickCaptureDraft() {
  await AsyncStorage.removeItem(QUICK_CAPTURE_PENDING_DRAFT_KEY);
}

function decodeTextParam(value) {
  try {
    return normalizeDraftText(decodeURIComponent(String(value ?? '').replace(/\+/g, ' ')));
  } catch {
    return normalizeDraftText(value);
  }
}

function queryTextParam(query = '') {
  const params = new URLSearchParams(String(query ?? '').replace(/^\?/, ''));
  return decodeTextParam(params.get('text') ?? '');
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
    text: decodeTextParam(parsed.searchParams.get('text') ?? ''),
  };
}

function parseManually(url) {
  const raw = String(url ?? '');
  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const [routePart, query = ''] = withoutScheme.split('?');
  const route = routePart.replace(/^\/+/, '').split('/')[0] ?? '';
  return {
    route,
    path: routePart,
    text: queryTextParam(query),
  };
}

export function parseQuickCaptureDeepLink(url) {
  if (!url) {
    return { isQuickCapture: false, route: '', path: '', text: '' };
  }

  let parsed;
  try {
    parsed = parseWithUrl(String(url));
  } catch {
    parsed = parseManually(url);
  }

  return {
    ...parsed,
    isQuickCapture: parsed.route === 'quick-capture',
  };
}
