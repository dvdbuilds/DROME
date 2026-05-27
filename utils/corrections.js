import * as Crypto from 'expo-crypto';

import { trackEvent } from './analytics';
import { getLocalItems, LOCAL_COLLECTIONS, materializeLocalItem, saveLocalItem, enqueueSyncOperation } from './localStore';
import { supabase } from './supabase';
import { processSyncQueue } from './sync';

const VALID_SOURCES = new Set(['brain_dump', 'manual_input', 'rhythm_input', 'task_review', 'dev']);
const VALID_TYPES = new Set(['category', 'preferred_time', 'both']);

function createId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeValue(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return text || null;
}

export function normalizeCorrectionText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function normalizeTitleKey(text) {
  return normalizeCorrectionText(text)
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function correctionTypeFor({ predictedCategory, correctCategory, predictedPreferredTime, correctPreferredTime }) {
  const categoryChanged =
    normalizeValue(predictedCategory) &&
    normalizeValue(correctCategory) &&
    normalizeValue(predictedCategory) !== normalizeValue(correctCategory);
  const preferredTimeChanged =
    normalizeValue(predictedPreferredTime) &&
    normalizeValue(correctPreferredTime) &&
    normalizeValue(predictedPreferredTime) !== normalizeValue(correctPreferredTime);

  if (categoryChanged && preferredTimeChanged) return 'both';
  if (categoryChanged) return 'category';
  if (preferredTimeChanged) return 'preferred_time';
  return null;
}

export function hasMeaningfulCorrection(payload = {}) {
  return Boolean(correctionTypeFor(payload));
}

export function buildCorrectionFromDraftChange({ source, originalDraft, updatedDraft }) {
  if (!originalDraft || !updatedDraft) {
    return null;
  }

  const predictedCategory =
    originalDraft.original_category ??
    originalDraft.predicted_category ??
    originalDraft.metadata?.predicted_category ??
    null;
  const predictedPreferredTime =
    originalDraft.original_preferred_time ??
    originalDraft.predicted_preferred_time ??
    originalDraft.metadata?.predicted_preferred_time ??
    null;
  const correctCategory = updatedDraft.category ?? null;
  const correctPreferredTime = updatedDraft.preferred_time ?? updatedDraft.preferredTime ?? null;
  const correctionType = correctionTypeFor({
    predictedCategory,
    correctCategory,
    predictedPreferredTime,
    correctPreferredTime,
  });

  if (!correctionType) {
    return null;
  }

  return {
    source,
    originalText: updatedDraft.title ?? originalDraft.title,
    predictedCategory,
    correctCategory,
    predictedPreferredTime,
    correctPreferredTime,
    correctionType,
  };
}

export async function submitClassificationCorrection({
  source = 'manual_input',
  originalText = null,
  predictedCategory = null,
  correctCategory = null,
  predictedPreferredTime = null,
  correctPreferredTime = null,
  correctionType = null,
} = {}) {
  const type = correctionType && VALID_TYPES.has(correctionType)
    ? correctionType
    : correctionTypeFor({ predictedCategory, correctCategory, predictedPreferredTime, correctPreferredTime });

  if (!type) {
    return { ok: false, reason: 'no_meaningful_correction' };
  }

  const { data: authData, error: userError } = await supabase.auth.getUser();
  const user = authData?.user ?? null;
  if (userError || !user?.id) {
    trackEvent('classification_correction_failed', {
      source,
      correction_type: type,
      predicted_category: normalizeValue(predictedCategory),
      correct_category: normalizeValue(correctCategory),
      predicted_preferred_time: normalizeValue(predictedPreferredTime),
      correct_preferred_time: normalizeValue(correctPreferredTime),
    });
    return { ok: false, reason: 'auth_required' };
  }

  const safeOriginalText = normalizeCorrectionText(originalText);
  const now = new Date().toISOString();
  const correction = {
    id: createId(),
    user_id: user.id,
    source: VALID_SOURCES.has(source) ? source : 'manual_input',
    original_text: safeOriginalText || null,
    task_title_normalized: normalizeTitleKey(safeOriginalText),
    predicted_category: normalizeValue(predictedCategory),
    correct_category: normalizeValue(correctCategory),
    predicted_preferred_time: normalizeValue(predictedPreferredTime),
    correct_preferred_time: normalizeValue(correctPreferredTime),
    correction_type: type,
    agreement_count: 1,
    synced: false,
    created_at: now,
    updated_at: now,
  };

  try {
    const local = await saveLocalItem(
      LOCAL_COLLECTIONS.classificationCorrections,
      user.id,
      correction,
      { local_id: correction.id, prefix: 'correction' },
    );
    await enqueueSyncOperation({
      type: 'create_classification_correction',
      entity: 'classification_correction',
      local_id: local.local_id,
      payload: correction,
    });
    void processSyncQueue();
    trackEvent('classification_correction_submitted', {
      source: correction.source,
      correction_type: correction.correction_type,
      predicted_category: correction.predicted_category,
      correct_category: correction.correct_category,
      predicted_preferred_time: correction.predicted_preferred_time,
      correct_preferred_time: correction.correct_preferred_time,
    });
    return { ok: true, correction };
  } catch (error) {
    if (__DEV__) {
      console.warn('[corrections] submit skipped:', error?.message ?? error);
    }
    trackEvent('classification_correction_failed', {
      source,
      correction_type: type,
      predicted_category: normalizeValue(predictedCategory),
      correct_category: normalizeValue(correctCategory),
      predicted_preferred_time: normalizeValue(predictedPreferredTime),
      correct_preferred_time: normalizeValue(correctPreferredTime),
    });
    return { ok: false, reason: 'save_failed' };
  }
}

export async function getUserCorrections(limit = 50) {
  const { data: authData } = await supabase.auth.getUser();
  const user = authData?.user ?? null;
  if (!user?.id) {
    return { ok: false, reason: 'auth_required', corrections: [] };
  }

  const local = await getLocalItems(LOCAL_COLLECTIONS.classificationCorrections, user.id);
  const corrections = local
    .map(materializeLocalItem)
    .filter(Boolean)
    .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())
    .slice(0, limit);

  return { ok: true, corrections };
}
