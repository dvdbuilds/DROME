const ACTION_PATTERNS = [
  'apply',
  'build',
  'buy',
  'call',
  'clean',
  'cook',
  'complete',
  'design',
  'edit',
  'email',
  'exercise',
  'finish',
  'get',
  'go',
  'journal',
  'make',
  'message',
  'pay',
  'pick up',
  'plan',
  'post',
  'pray',
  'prepare',
  'read',
  'record',
  'reply',
  'research',
  'revise',
  'review',
  'send',
  'study',
  'submit',
  'text',
  'wash',
  'workout',
  'write',
];

const VAGUE_PATTERNS = [
  "i'm tired",
  'im tired',
  'life is hard',
  "i don't know",
  'i dont know',
  'nothing',
  'stressed',
  'overwhelmed',
];

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleKey(title) {
  return normalize(title)
    .replace(/\b(the|a|an|my|to|for|and)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function endOfDay(date) {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function nextWeekday(dayName) {
  const target = DAY_NAMES.indexOf(dayName);
  if (target < 0) return null;

  const now = new Date();
  const daysUntil = (target - now.getDay() + 7) % 7 || 7;
  return endOfDay(addDays(now, daysUntil)).toISOString();
}

export function parseBrainDump(text) {
  return String(text ?? '')
    .replace(/[•◦▪▫‣⁃]/g, '\n')
    .replace(/\r/g, '\n')
    .split(/\n|;|,(?=\s*(?:i\s|remind|don'?t|call|email|apply|study|buy|finish|write|read|review|send|text|reply|pay|clean|prepare|make|cook|wash|get|go|workout|exercise|journal|pray|plan|design|build|edit|record|post|revise|research|submit|pick))/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function cleanTaskTitle(title) {
  return String(title ?? '')
    .trim()
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/^(i\s+need\s+to|i\s+have\s+to|i\s+gotta|gotta|need\s+to|have\s+to|remind\s+me\s+to|don'?t\s+forget\s+to)\s+/i, '')
    .replace(/\b(today|tomorrow|this week|by\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, (char) => char.toUpperCase());
}

export function inferCategory(title) {
  const normalized = normalize(title);
  if (/\b(call|email|text|reply|message|send|lecturer|contact)\b/.test(normalized)) {
    return 'personal';
  }
  if (/\b(study|read|review|chapter|learn|research|revise)\b/.test(normalized)) {
    return 'learning';
  }
  if (/\b(buy|pick up|get|collect|drop off|soap|grocer|store|market|clean|wash|dinner|breakfast|lunch)\b/.test(normalized)) {
    return 'routine';
  }
  if (/\b(workout|gym|run|walk|exercise|doctor|sleep|meal)\b/.test(normalized)) {
    return 'health';
  }
  return 'focus';
}

export function inferImportance(title) {
  const normalized = normalize(title);
  if (/\b(urgent|critical|deadline|today|tomorrow|by\s+\w+|submit|application|internship)\b/.test(normalized)) {
    return 'critical';
  }
  if (/\b(finish|complete|prepare|study|apply|important)\b/.test(normalized)) {
    return 'a_lot';
  }
  return 'kinda';
}

export function inferEstimatedMinutes(title) {
  const normalized = normalize(title);
  if (/\b(call|text|reply|email|buy|pay|send|pray|journal|post)\b/.test(normalized)) return 15;
  if (/\b(study|read|review|revise|research|prepare|make|cook|clean|wash|workout|exercise|go)\b/.test(normalized)) return 30;
  if (/\b(apply|application|essay|report|project|finish|complete|write|design|build|edit|record)\b/.test(normalized)) return 60;
  return null;
}

export function inferTiming(title) {
  const normalized = normalize(title);
  const timing = {
    preferred_time: 'anytime',
    due_date: null,
    due_time: null,
  };

  if (/\btomorrow\b/.test(normalized)) {
    timing.due_date = endOfDay(addDays(new Date(), 1)).toISOString();
  } else if (/\btoday\b/.test(normalized)) {
    timing.due_date = endOfDay(new Date()).toISOString();
  } else if (/\bthis week\b/.test(normalized)) {
    timing.due_date = endOfDay(addDays(new Date(), 7)).toISOString();
  } else {
    const weekdayMatch = normalized.match(/\bby\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
    if (weekdayMatch) {
      timing.due_date = nextWeekday(weekdayMatch[1]);
    }
  }

  if (/\b(morning|am)\b/.test(normalized)) timing.preferred_time = 'morning';
  if (/\b(afternoon|lunch|market)\b/.test(normalized)) timing.preferred_time = 'afternoon';
  if (/\b(breakfast)\b/.test(normalized)) timing.preferred_time = 'morning';
  if (/\b(evening|tonight|dinner|supper)\b/.test(normalized)) timing.preferred_time = 'evening';
  if (/\b(night|late)\b/.test(normalized)) timing.preferred_time = 'night';

  return timing;
}

function isActionable(text) {
  const normalized = normalize(text);
  if (!normalized || normalized.length < 3) return false;
  if (VAGUE_PATTERNS.some((pattern) => normalized.includes(pattern))) {
    return ACTION_PATTERNS.some((pattern) => normalized.includes(pattern));
  }
  return ACTION_PATTERNS.some((pattern) => normalized.includes(pattern)) ||
    /^(i\s+need\s+to|i\s+have\s+to|remind\s+me\s+to|don'?t\s+forget\s+to|gotta|need\s+to|have\s+to)\b/.test(normalized);
}

export function extractTaskDrafts(text) {
  const seen = new Set();
  return parseBrainDump(text)
    .flatMap((part) => {
      const andSplit = part.split(/\s+(?:and|&)\s+(?=(?:call|email|apply|study|buy|finish|write|read|review|send|text|reply|pay|clean|prepare|make|cook|wash|get|go|workout|exercise|journal|pray|plan|design|build|edit|record|post|revise|research|submit|pick)\b)/i);
      return andSplit.map((item) => item.trim()).filter(Boolean);
    })
    .filter(isActionable)
    .map((raw, index) => {
      const title = cleanTaskTitle(raw);
      const key = titleKey(title);
      if (!key || seen.has(key)) return null;
      seen.add(key);

      const timing = inferTiming(raw);
      const importance = inferImportance(raw);
      return {
        id: `draft-${Date.now()}-${index}`,
        selected: true,
        title,
        category: inferCategory(raw),
        importance,
        difficulty: importance === 'critical' ? '5' : importance === 'a_lot' ? '3' : '1',
        estimated_minutes: inferEstimatedMinutes(raw),
        preferred_time: timing.preferred_time,
        due_date: timing.due_date,
        due_time: timing.due_time,
      };
    })
    .filter(Boolean);
}
