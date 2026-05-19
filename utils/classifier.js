import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import nlp from 'compromise';

import { LOCAL_COLLECTIONS, enqueueSyncOperation, saveLocalItem } from './localStore';
import { processSyncQueue } from './sync';

const CORRECTION_QUEUE_KEY = 'classification_correction_queue';

const CATEGORY_PATTERNS = {
  writing: [
    'write',
    'draft',
    'essay',
    'article',
    'blog',
    'finish the report',
    'complete the document',
    'report',
    'document',
  ],
  communication: ['call', 'email', 'text', 'reply', 'message', 'respond', 'contact'],
  errand: ['buy', 'pick up', 'get', 'collect', 'drop off', 'go to', 'visit'],
  study: ['study', 'read', 'review', 'revise', 'learn', 'research', 'prepare for'],
  exercise: ['workout', 'gym', 'run', 'exercise', 'train', 'walk', 'jog'],
};

const WRITING_BLOCKLIST = ['report the', 'report to', 'report him', 'report her', 'report it'];
const DIFFICULTY_BOOSTERS = ['finish', 'complete', 'prepare', 'project', 'application'];

function createId() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeTitle(title) {
  return String(title ?? '')
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ');
}

function includesPhrase(normalizedTitle, phrase) {
  return normalizedTitle.includes(normalizeTitle(phrase));
}

function safeTerms(doc) {
  try {
    return doc.terms().json().map((term) => term.text?.toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

function getNlpParts(title) {
  try {
    const doc = nlp(title);
    return {
      terms: safeTerms(doc),
      verbs: doc.verbs().out('array').map((item) => item.toLowerCase()),
      nouns: doc.nouns().out('array').map((item) => item.toLowerCase()),
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[classifier] compromise fallback:', error?.message ?? error);
    }
    const terms = normalizeTitle(title).split(' ').filter(Boolean);
    return { terms, verbs: [], nouns: [] };
  }
}

function scorePattern({ normalizedTitle, terms, verbs, nouns }, category, pattern) {
  const normalizedPattern = normalizeTitle(pattern);
  const patternWords = normalizedPattern.split(' ').filter(Boolean);
  const primary = patternWords[0];

  if (!primary) {
    return 0;
  }

  if (category === 'writing' && primary === 'report') {
    if (WRITING_BLOCKLIST.some((phrase) => includesPhrase(normalizedTitle, phrase))) {
      return 0;
    }
  }

  if (includesPhrase(normalizedTitle, normalizedPattern)) {
    return patternWords.length > 1 ? 0.92 : 0.76;
  }

  const firstTerm = terms[0];
  if (firstTerm === primary && verbs.includes(primary)) {
    return 0.9;
  }

  if (verbs.includes(primary)) {
    return 0.82;
  }

  if (nouns.includes(primary) || terms.includes(primary)) {
    return 0.68;
  }

  return 0;
}

export function classifyWithNLP(title) {
  const normalizedTitle = normalizeTitle(title);
  if (!normalizedTitle) {
    return { category: 'generic', confidence: 0 };
  }

  const parts = {
    normalizedTitle,
    ...getNlpParts(normalizedTitle),
  };

  const scores = Object.entries(CATEGORY_PATTERNS).map(([category, patterns]) => ({
    category,
    confidence: Math.max(
      ...patterns.map((pattern) => scorePattern(parts, category, pattern)),
      0,
    ),
  }));

  const best = scores.sort((a, b) => b.confidence - a.confidence)[0];

  if (!best || best.confidence <= 0) {
    return { category: 'generic', confidence: 0.35 };
  }

  return {
    category: best.category,
    confidence: Math.min(1, Math.max(0, best.confidence)),
  };
}

export function getClassificationDecision(result) {
  return {
    ...result,
    askUser: result.confidence < 0.6,
  };
}

async function queueCorrection(correction) {
  try {
    const raw = await AsyncStorage.getItem(CORRECTION_QUEUE_KEY);
    const queue = raw ? JSON.parse(raw) : [];
    await AsyncStorage.setItem(CORRECTION_QUEUE_KEY, JSON.stringify([...queue, correction]));
  } catch (error) {
    if (__DEV__) {
      console.warn('[classifier] correction queue skipped:', error?.message ?? error);
    }
  }
}

export async function saveCorrection(taskTitle, predictedCategory, correctCategory, userId) {
  const correction = {
    id: createId(),
    user_id: userId,
    task_title: String(taskTitle ?? ''),
    task_title_normalized: normalizeTitle(taskTitle),
    predicted_category: predictedCategory ?? null,
    correct_category: correctCategory,
    confidence: null,
    implicit: false,
    synced: false,
    created_at: new Date().toISOString(),
  };

  await queueCorrection(correction);

  if (!userId || !correctCategory) {
    return { ok: false, data: correction, message: 'Missing user id or correction.' };
  }

  try {
    const local = await saveLocalItem(
      LOCAL_COLLECTIONS.classificationCorrections,
      userId,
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
    return { ok: true, data: correction, queued: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[classifier] correction local save skipped:', error?.message ?? error);
    }
    return { ok: false, data: correction, message: 'Could not save correction on this device.' };
  }
}

function clampDifficulty(value) {
  return Math.min(5, Math.max(1, Math.round(value)));
}

export function getDifficulty(category, title) {
  const normalizedTitle = normalizeTitle(title);
  const words = normalizedTitle.split(' ').filter(Boolean);
  const clauseCount = normalizedTitle.split(/\b(and|then|after|before|with)\b|,/).length;
  const hasBooster = DIFFICULTY_BOOSTERS.some((word) => words.includes(word));

  const defaults = {
    writing: 3,
    communication: 1.5,
    errand: 1,
    study: 2.5,
    exercise: 2,
    generic: 2,
  };

  let difficulty = defaults[category] ?? defaults.generic;

  if (words.length >= 8) difficulty += 0.5;
  if (words.length >= 14) difficulty += 0.5;
  if (clauseCount >= 3) difficulty += 0.5;
  if (hasBooster) difficulty += 0.75;

  if (category === 'communication' && words.length <= 5 && !hasBooster) {
    difficulty -= 0.25;
  }

  return clampDifficulty(difficulty);
}

export function classifyTask(title) {
  const classification = getClassificationDecision(classifyWithNLP(title));

  return {
    category: classification.category,
    difficulty: getDifficulty(classification.category, title),
    confidence: classification.confidence,
    askUser: classification.askUser,
  };
}
