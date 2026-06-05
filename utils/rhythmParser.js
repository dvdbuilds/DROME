import { extractTaskDrafts } from './brainDump';

const DAY_MAP = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const MONTH_MAP = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const TIME_WORDS = ['morning', 'afternoon', 'evening', 'night'];
const WEEKDAY_WORDS = new Set(Object.keys(DAY_MAP));
const RECURRENCE_SINGLE_WORDS = new Set([
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);
const ACTION_WORDS = new Set([
  'apply',
  'book',
  'buy',
  'call',
  'clean',
  'cook',
  'email',
  'exercise',
  'finish',
  'gym',
  'journal',
  'meditate',
  'plan',
  'practice',
  'read',
  'reply',
  'review',
  'run',
  'send',
  'study',
  'submit',
  'walk',
  'workout',
  'work',
  'write',
]);
const TASK_SPLIT_ACTION_PATTERN = [
  'apply',
  'book',
  'buy',
  'call',
  'clean',
  'email',
  'finish',
  'get',
  'pay',
  'read',
  'review',
  'send',
  'study',
  'submit',
  'write',
].join('|');
const RECURRENCE_PATTERN = /\b(every|daily|weekly|monthly|yearly|weekdays?|weekends?)\b/i;
const ONE_OFF_TASK_PATTERN = /\b(today|tomorrow|due|deadline|assignment|submit|turn in|by\s+\w+)\b/i;
const NUMBER_WORDS = {
  once: 1,
  one: 1,
  twice: 2,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
};

function nowId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function titleCase(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function compactText(text) {
  return String(text ?? '')
    .replace(/[•*-]\s*/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function getTokens(text) {
  const tokens = [];
  const regex = /[a-z0-9]+/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    tokens.push({
      value: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function isRecurrenceMarkerAt(tokens, index) {
  const token = tokens[index]?.value;
  const next = tokens[index + 1]?.value;
  const afterNext = tokens[index + 2]?.value;
  if (!token) return null;

  if (RECURRENCE_SINGLE_WORDS.has(token)) {
    return { startIndex: index, endIndex: index };
  }

  if (token === 'every') {
    if (['morning', 'afternoon', 'evening', 'night', 'day', 'week', 'month', 'year', 'weekday', 'weekdays', 'weekend', 'weekends'].includes(next)) {
      return { startIndex: index, endIndex: index + 1 };
    }
    if (WEEKDAY_WORDS.has(next)) {
      let endIndex = index + 1;
      while (WEEKDAY_WORDS.has(tokens[endIndex + 1]?.value)) {
        endIndex += 1;
      }
      return { startIndex: index, endIndex };
    }
  }

  if (
    (token === 'once' || token === 'twice' || /^\d+$/.test(token) || NUMBER_WORDS[token]) &&
    next === 'times' &&
    afterNext === 'a' &&
    ['week', 'month'].includes(tokens[index + 3]?.value)
  ) {
    return { startIndex: index, endIndex: index + 3 };
  }

  return null;
}

function findSegmentStart(tokens, markerIndex, previousMarkerEndIndex) {
  const lowerBound = Math.max(0, previousMarkerEndIndex + 1);
  for (let index = markerIndex - 1; index >= lowerBound; index -= 1) {
    if (ACTION_WORDS.has(tokens[index]?.value)) {
      return index;
    }
  }
  return lowerBound;
}

function detectRecurringSegmentMatches(text) {
  const normalized = compactText(text);
  if (!normalized) return [];

  const tokens = getTokens(normalized);
  const markers = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const marker = isRecurrenceMarkerAt(tokens, index);
    if (marker) {
      markers.push(marker);
      index = marker.endIndex;
    }
  }

  if (markers.length <= 1) {
    return [];
  }

  const segments = [];
  let previousMarkerEndIndex = -1;
  markers.forEach((marker, markerPosition) => {
    const startIndex = findSegmentStart(tokens, marker.startIndex, previousMarkerEndIndex);
    const nextMarker = markers[markerPosition + 1];
    const nextStartIndex = nextMarker
      ? findSegmentStart(tokens, nextMarker.startIndex, marker.endIndex)
      : tokens.length;
    const endTokenIndex = nextStartIndex > marker.endIndex ? nextStartIndex - 1 : marker.endIndex;
    const start = tokens[startIndex]?.start;
    const end = tokens[endTokenIndex]?.end;

    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      segments.push({
        text: normalized.slice(start, end).trim().replace(/\s+\band$/i, '').trim(),
        start,
        end,
        markerCount: 1,
      });
    }
    previousMarkerEndIndex = marker.endIndex;
  });

  const seen = new Set();
  return segments.filter((segment) => {
    const key = segment.text.toLowerCase();
    if (!segment.text || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function detectRecurringSegments(text) {
  return detectRecurringSegmentMatches(text).map((segment) => segment.text);
}

export function splitMultipleRhythms(text) {
  const normalized = compactText(text);
  if (!normalized) return [];

  const detected = detectRecurringSegments(normalized);
  if (detected.length > 1) {
    return detected;
  }

  return normalized
    .split(/\n|;|,(?=\s*[a-z0-9])/i)
    .flatMap((part) =>
      part.split(/\s+\band\b\s+(?=[a-z0-9].*\b(?:every|daily|weekly|monthly|night|morning|week|month)\b)/i),
    )
    .flatMap((part) => splitRecurringPrefixFromOneOffTask(part))
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitRecurringPrefixFromOneOffTask(text) {
  const part = compactText(text);
  if (!RECURRENCE_PATTERN.test(part)) return [part];

  const pieces = part.split(new RegExp(`\\s+and\\s+(?=(?:${TASK_SPLIT_ACTION_PATTERN})\\b)`, 'i'));
  if (pieces.length < 2) return [part];

  const first = pieces[0].trim();
  const rest = pieces.slice(1).join(' and ').trim();
  if (!first || !rest || !RECURRENCE_PATTERN.test(first) || !ONE_OFF_TASK_PATTERN.test(rest)) {
    return [part];
  }

  return [first, rest];
}

export function extractPreferredTime(text) {
  const normalized = compactText(text).toLowerCase();
  return TIME_WORDS.find((word) => new RegExp(`\\b${word}\\b`).test(normalized)) ?? 'anytime';
}

export function extractScheduledTime(text) {
  const normalized = compactText(text).toLowerCase();
  const atMatch = normalized.match(/\bat\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(am|pm)?\b/);
  const plainMatch = normalized.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const match = atMatch ?? plainMatch;
  if (!match) return null;

  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridian = match[3];

  if (meridian === 'pm' && hour < 12) hour += 12;
  if (meridian === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function extractDays(text) {
  const normalized = compactText(text).toLowerCase();
  if (/\bweekdays?\b/.test(normalized)) return [1, 2, 3, 4, 5];
  if (/\bweekends?\b/.test(normalized)) return [0, 6];

  const found = [];
  Object.entries(DAY_MAP).forEach(([name, index]) => {
    if (new RegExp(`\\b${name}\\b`).test(normalized) && !found.includes(index)) {
      found.push(index);
    }
  });
  return found.sort((a, b) => a - b);
}

export function extractDates(text) {
  const normalized = compactText(text).toLowerCase();
  const fixedDates = [];
  const monthly = normalized.match(/\b(?:monthly|every month|on the)\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (monthly) {
    const day = Number(monthly[1]);
    if (day >= 1 && day <= 31) fixedDates.push(day);
  }

  let scheduledMonth = null;
  let scheduledMonthDay = null;
  const yearly = normalized.match(
    /\b(?:every year|yearly)\s+(?:on\s+)?([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?\b/,
  );
  if (yearly) {
    scheduledMonth = MONTH_MAP[yearly[1]] ?? null;
    const day = Number(yearly[2]);
    scheduledMonthDay = day >= 1 && day <= 31 ? day : null;
  }

  return { fixed_dates: fixedDates, scheduled_month: scheduledMonth, scheduled_month_day: scheduledMonthDay };
}

export function extractEstimatedMinutes(text) {
  const normalized = compactText(text).toLowerCase();
  const hourMatch = normalized.match(/\bfor\s+(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  if (hourMatch) return Math.min(Math.round(Number(hourMatch[1]) * 60), 480);

  const minuteMatch = normalized.match(/\bfor\s+(\d{1,3})\s*(?:minutes?|mins?|m)\b/);
  if (minuteMatch) return Math.min(Number(minuteMatch[1]), 480);

  return null;
}

export function extractFrequency(text) {
  const normalized = compactText(text).toLowerCase();
  const tooFrequent = normalized.match(/\bevery\s+(\d+)\s*(minutes?|mins?)\b/);
  if (tooFrequent && Number(tooFrequent[1]) < 30) {
    return {
      input_type: 'nudge',
      frequency: 'custom',
      message: 'This may work better as a gentle nudge than a rhythm.',
      confidence: 0.82,
    };
  }

  const target = normalized.match(/\b(\d+|once|twice|one|two|three|four|five|six|seven)\s+times?\s+a\s+(week|month)\b/);
  if (target) {
    const count = Number(target[1]) || NUMBER_WORDS[target[1]] || 1;
    return {
      frequency: target[2] === 'month' ? 'monthly' : 'weekly',
      scheduling_style: 'flexible',
      target_frequency_count: count,
      target_frequency_unit: target[2],
      confidence: 0.86,
    };
  }

  const days = extractDays(normalized);
  if (days.length > 0) {
    return {
      frequency: 'weekly',
      scheduling_style: 'fixed',
      fixed_days: days,
      confidence: 0.88,
    };
  }

  const dates = extractDates(normalized);
  if (dates.scheduled_month && dates.scheduled_month_day) {
    return {
      frequency: 'yearly',
      scheduling_style: 'fixed',
      scheduled_month: dates.scheduled_month,
      scheduled_month_day: dates.scheduled_month_day,
      confidence: 0.78,
    };
  }
  if (dates.fixed_dates.length > 0 || /\b(monthly|every month)\b/.test(normalized)) {
    return {
      frequency: 'monthly',
      scheduling_style: dates.fixed_dates.length > 0 ? 'fixed' : 'flexible',
      fixed_dates: dates.fixed_dates.length > 0 ? dates.fixed_dates : null,
      confidence: 0.78,
    };
  }

  if (/\b(every day|daily|every morning|every afternoon|every evening|every night)\b/.test(normalized)) {
    return { frequency: 'daily', scheduling_style: 'flexible', confidence: 0.88 };
  }

  if (/\b(weekly|every week)\b/.test(normalized)) {
    return { frequency: 'weekly', scheduling_style: 'flexible', confidence: 0.76 };
  }

  if (/\b(routinely|regularly)\b/.test(normalized)) {
    return { frequency: 'custom', scheduling_style: 'flexible', custom_every: 2, custom_unit: 'days', confidence: 0.62 };
  }

  return null;
}

export function normalizeRhythmTitle(text) {
  return titleCase(
    compactText(text)
      .replace(/\bi\s+(need|want|have)\s+to\s+/gi, '')
      .replace(/\b(remind me to|don't forget to|remember to)\s+/gi, '')
      .replace(/\bevery\s+(morning|afternoon|evening|night|day|week|month|year)\b/gi, '')
      .replace(/\b(daily|weekly|monthly|yearly|weekdays?|weekends?|routinely|regularly)\b/gi, '')
      .replace(/\bevery\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))*\b/gi, '')
      .replace(/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi, '')
      .replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, '')
      .replace(/\b\d{1,2}:\d{2}\b/g, '')
      .replace(/\b(?:for\s+)?\d+\s*(?:minutes?|mins?|hours?|hrs?)\b/gi, '')
      .replace(/\b(?:\d+|once|twice|one|two|three|four|five|six|seven)\s+times?\s+a\s+(?:week|month)\b/gi, '')
      .replace(/\bmonthly\s+(?:on\s+)?(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

export function validateParsedRhythm(parsed) {
  if (!parsed?.title || !parsed?.frequency) {
    return { ok: false, reason: 'missing_action' };
  }
  if (parsed.title.length < 2) {
    return { ok: false, reason: 'too_vague' };
  }
  return { ok: true };
}

function makeRhythmDraft(text, index = 0) {
  const frequency = extractFrequency(text);
  if (!frequency) return null;
  if (frequency.input_type === 'nudge') {
    return { nudge: true, message: frequency.message, confidence: frequency.confidence };
  }

  const title = normalizeRhythmTitle(text);
  const rhythm = {
    id: nowId(`rhythm-draft-${index}`),
    selected: true,
    title,
    frequency: frequency.frequency,
    scheduling_style: frequency.scheduling_style ?? 'flexible',
    fixed_days: frequency.fixed_days ?? null,
    preferred_days: null,
    fixed_dates: frequency.fixed_dates ?? null,
    preferred_dates: null,
    target_frequency_count: frequency.target_frequency_count ?? null,
    target_frequency_unit: frequency.target_frequency_unit ?? null,
    custom_every: frequency.custom_every ?? null,
    custom_unit: frequency.custom_unit ?? null,
    scheduled_month: frequency.scheduled_month ?? null,
    scheduled_month_day: frequency.scheduled_month_day ?? null,
    preferred_time: extractPreferredTime(text),
    scheduled_time: extractScheduledTime(text),
    estimated_minutes: extractEstimatedMinutes(text),
    auto_surface: true,
    needs_breakdown: false,
    confidence: frequency.confidence ?? 0.7,
  };

  const validation = validateParsedRhythm(rhythm);
  return validation.ok ? rhythm : null;
}

export function parseRhythmTextRuleBased(text) {
  const segmentMatches = detectRecurringSegmentMatches(text);
  const parts = segmentMatches.length > 1 ? segmentMatches.map((segment) => segment.text) : splitMultipleRhythms(text);
  const rhythms = [];
  const nudges = [];

  parts.forEach((part, index) => {
    const parsed = makeRhythmDraft(part, index);
    if (parsed?.nudge) {
      nudges.push({ id: nowId('nudge'), text: part, message: parsed.message, confidence: parsed.confidence });
    } else if (parsed) {
      rhythms.push(parsed);
    }
  });

  let taskText = text;
  if (segmentMatches.length > 1) {
    const normalized = compactText(text);
    let cursor = 0;
    const leftovers = [];
    segmentMatches
      .sort((a, b) => a.start - b.start)
      .forEach((segment) => {
        if (segment.start > cursor) {
          leftovers.push(normalized.slice(cursor, segment.start));
        }
        cursor = Math.max(cursor, segment.end);
      });
    if (cursor < normalized.length) {
      leftovers.push(normalized.slice(cursor));
    }
    taskText = leftovers.join(' ').replace(/\s+\band\s+/gi, ' ');
  }

  const taskDrafts = extractTaskDrafts(taskText).filter((task) => {
    const normalizedTask = String(task.title ?? '').toLowerCase();
    if (/\b(every|daily|weekly|monthly|yearly|weekdays?|weekends?)\b/.test(normalizedTask)) {
      return false;
    }
    return !rhythms.some((rhythm) => {
      const rhythmTitle = String(rhythm.title ?? '').toLowerCase();
      return normalizedTask === rhythmTitle || normalizedTask.includes(rhythmTitle);
    });
  });

  if (nudges.length > 0 && rhythms.length === 0 && taskDrafts.length === 0) {
    return {
      input_type: 'nudge',
      tasks: [],
      rhythms: [],
      nudges,
      needs_clarification: false,
      suggested_destination: 'nudge',
      message: 'This may work better as a gentle nudge than a rhythm.',
      confidence: 0.82,
      used_ai: false,
    };
  }

  if (rhythms.length > 0 && taskDrafts.length > 0) {
    return {
      input_type: 'mixed',
      tasks: taskDrafts,
      rhythms,
      nudges,
      needs_clarification: false,
      suggested_destination: 'brain_dump',
      message: 'I found both tasks and rhythms.',
      confidence: 0.78,
      used_ai: false,
    };
  }

  if (rhythms.length > 0) {
    return {
      input_type: 'recurring_rhythm',
      tasks: [],
      rhythms,
      nudges,
      needs_clarification: false,
      suggested_destination: 'rhythms',
      message: null,
      confidence: Math.max(...rhythms.map((rhythm) => rhythm.confidence ?? 0.7)),
      used_ai: false,
    };
  }

  if (taskDrafts.length > 1) {
    return {
      input_type: 'multi_item_dump',
      tasks: taskDrafts,
      rhythms: [],
      nudges,
      needs_clarification: false,
      suggested_destination: 'tasks',
      message: null,
      confidence: 0.74,
      used_ai: false,
    };
  }

  if (taskDrafts.length === 1) {
    return {
      input_type: 'one_time_task',
      tasks: taskDrafts,
      rhythms: [],
      nudges,
      needs_clarification: false,
      suggested_destination: 'tasks',
      message: null,
      confidence: 0.72,
      used_ai: false,
    };
  }

  return {
    input_type: 'too_vague',
    tasks: [],
    rhythms: [],
    nudges,
    needs_clarification: true,
    suggested_destination: null,
    message: 'I need one clear action to turn this into something useful.',
    confidence: 0.55,
    used_ai: false,
  };
}

export async function parseRhythmText(text, options = {}) {
  if (options.useAi && typeof options.aiParser === 'function') {
    const aiResult = await options.aiParser(text);
    if (aiResult?.ok) {
      return aiResult.result;
    }
  }
  return parseRhythmTextRuleBased(text);
}
