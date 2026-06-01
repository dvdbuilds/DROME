const TYPE_OPTIONS = ['task', 'rhythm', 'reminder', 'social_reminder', 'execution_window'];
const WEEKDAY_INDEX = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

function safeTitle(value, fallback = 'Calendar item') {
  const title = String(value ?? '').replace(/\s+/g, ' ').trim();
  return (title || fallback).slice(0, 140);
}

function asDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const date = asDate(value);
  return date ? date.toISOString().slice(0, 10) : null;
}

function formatTime(value) {
  const date = asDate(value);
  if (!date) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function minutesBetween(startValue, endValue) {
  const start = asDate(startValue);
  const end = asDate(endValue);
  if (!start || !end) return null;
  const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

function hasAny(text, patterns) {
  return patterns.some((pattern) => pattern.test(text));
}

function titleText(item = {}) {
  return safeTitle(item.title, '').toLowerCase();
}

function weekdayFromStart(item = {}) {
  const date = asDate(item.start_at);
  return date ? date.getDay() : null;
}

function parseWeekdaysFromText(text = '') {
  const days = [];
  Object.entries(WEEKDAY_INDEX).forEach(([name, index]) => {
    const shortName = name.slice(0, 3);
    if (new RegExp(`\\b(${name}|${shortName})\\b`, 'i').test(text)) {
      days.push(index);
    }
  });
  return [...new Set(days)].sort((a, b) => a - b);
}

function preferredTimeFromHour(hour) {
  if (!Number.isFinite(hour)) return 'anytime';
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  if (hour < 21) return 'evening';
  return 'night';
}

function taskPayload(item = {}) {
  const title = safeTitle(item.title);
  return {
    title,
    category: titleText(item).includes('exam') || titleText(item).includes('test') ? 'study' : 'focus',
    importance: hasAny(titleText(item), [/\bexam\b/, /\bdeadline\b/, /\bdue\b/]) ? 'critical' : 'a_lot',
    difficulty: '3',
    estimated_minutes: null,
    preferred_time: 'anytime',
    due_date: formatDate(item.start_at),
    due_time: item.all_day ? null : formatTime(item.start_at),
    source: 'calendar_import',
    status: 'active',
    is_actionable: true,
    original_text: title.slice(0, 160),
  };
}

function rhythmPayload(item = {}) {
  const start = asDate(item.start_at);
  const title = safeTitle(item.title);
  const titleDays = parseWeekdaysFromText(title);
  const startDay = weekdayFromStart(item);
  const fixedDays = titleDays.length ? titleDays : Number.isFinite(startDay) ? [startDay] : null;
  const scheduledTime = item.all_day ? null : formatTime(item.start_at);
  return {
    title,
    frequency: 'weekly',
    scheduling_style: fixedDays?.length ? 'fixed' : 'flexible',
    fixed_days: fixedDays,
    scheduled_day: fixedDays?.[0] ?? null,
    preferred_time: preferredTimeFromHour(start?.getHours()),
    scheduled_time: scheduledTime,
    estimated_minutes: minutesBetween(item.start_at, item.end_at),
    auto_surface: true,
    source: 'calendar_import',
  };
}

function reminderPayload(item = {}) {
  const title = safeTitle(item.title);
  const start = asDate(item.start_at);
  const reminderAt = start ? new Date(start.getTime() - 30 * 60000) : null;
  return {
    title: `Prepare for ${title}`,
    reminder_at: reminderAt && reminderAt.getTime() > Date.now() ? reminderAt.toISOString() : null,
    source: 'calendar_import',
    calendar_item_id: item.id ?? null,
  };
}

function socialReminderPayload(item = {}) {
  const rawTitle = safeTitle(item.title);
  const name = rawTitle.replace(/\b(birthday|bday)\b/gi, '').replace(/\s+/g, ' ').trim();
  return {
    title: name ? `Message ${name}` : 'Birthday reminder',
    reminder_at: item.start_at ?? null,
    source: 'calendar_import',
    calendar_item_id: item.id ?? null,
  };
}

function executionWindowPayload(item = {}) {
  return {
    title: safeTitle(item.title),
    start_at: item.start_at ?? null,
    end_at: item.end_at ?? null,
    estimated_minutes: minutesBetween(item.start_at, item.end_at),
    source: 'calendar_import',
    calendar_item_id: item.id ?? null,
  };
}

function suggestion(type, confidence, reason, item = {}) {
  const payload = {};
  if (type === 'task') payload.task = taskPayload(item);
  if (type === 'rhythm') payload.rhythm = rhythmPayload(item);
  if (type === 'reminder') payload.reminder = reminderPayload(item);
  if (type === 'social_reminder') payload.social_reminder = socialReminderPayload(item);
  if (type === 'execution_window') payload.execution_window = executionWindowPayload(item);
  return { type, confidence, reason, payload };
}

export function classifyCalendarItem(item = {}) {
  const text = titleText(item);
  const itemType = String(item.itemType ?? item.item_type ?? 'event').toLowerCase();
  const recurring = Boolean(item.is_recurring || item.recurrence_summary);
  const allDay = item.all_day === true;
  const hasStartTime = Boolean(item.start_at) && !allDay;

  if (itemType === 'birthday' || hasAny(text, [/\bbirthday\b/, /\bbday\b/])) {
    return suggestion('social_reminder', 'high', 'birthday item', item);
  }

  if (hasAny(text, [/\bholiday\b/, /\bpublic holiday\b/, /\btravel time\b/, /\bbusy\b/, /\bunavailable\b/, /\bout of office\b/, /\booo\b/, /\bprivate\b/])) {
    return suggestion('reminder', 'low', 'calendar item', item);
  }

  if (itemType === 'reminder') {
    if (
      hasAny(text, [
        /\bsubmit\b/,
        /\bdeadline\b/,
        /\bdue\b/,
        /\bturn in\b/,
        /\bassignment\b/,
        /\bexam\b/,
        /\btest\b/,
        /\bpresentation\b/,
        /\bproject\b/,
      ])
    ) {
      return suggestion('task', 'high', 'reminder deadline keyword', item);
    }

    return suggestion('task', 'medium', 'calendar reminder', item);
  }

  if (
    recurring &&
    hasAny(text, [
      /\bgym\b/,
      /\bworkout\b/,
      /\bclass\b/,
      /\bstudy\b/,
      /\bpractice\b/,
      /\blesson\b/,
      /\btherapy\b/,
      /\btraining\b/,
    ])
  ) {
    return suggestion('rhythm', 'high', 'recurring action', item);
  }

  if (
    hasAny(text, [
      /\bsubmit\b/,
      /\bdeadline\b/,
      /\bdue\b/,
      /\bturn in\b/,
      /\bassignment\b/,
      /\bexam\b/,
      /\btest\b/,
      /\bpresentation\b/,
      /\bproject\b/,
    ])
  ) {
    return suggestion(allDay ? 'task' : 'task', allDay ? 'high' : 'medium', 'deadline keyword', item);
  }

  if (
    hasStartTime &&
    hasAny(text, [
      /\bclass\b/,
      /\bmeeting\b/,
      /\bstudy group\b/,
      /\bappointment\b/,
      /\bexam\b/,
      /\binterview\b/,
    ])
  ) {
    return suggestion('reminder', 'medium', 'prep event', item);
  }

  if (
    hasAny(text, [
      /\bstudy\b/,
      /\bfocus\b/,
      /\bwork block\b/,
      /\bdeep work\b/,
      /\bproject time\b/,
      /\brevision\b/,
    ])
  ) {
    return suggestion('execution_window', 'medium', 'time block', item);
  }

  return suggestion('task', 'low', 'general calendar item', item);
}

export function buildCalendarConversionSuggestion(item = {}, overrideType = null) {
  // TODO: Add an optional server-side Haiku classifier before this rule fallback.
  // Keep client-side rules as the privacy-safe default and never call Claude from the app.
  const normalizedOverride = TYPE_OPTIONS.includes(overrideType) ? overrideType : null;
  if (!normalizedOverride) {
    return classifyCalendarItem(item);
  }
  return suggestion(normalizedOverride, 'medium', 'user selected type', item);
}

export function getCalendarSuggestionSummary(item = {}) {
  const suggestionResult = buildCalendarConversionSuggestion(item, item.suggested_type);
  return {
    type: suggestionResult.type,
    confidence: suggestionResult.confidence,
    reason: suggestionResult.reason,
    payload: suggestionResult.payload,
  };
}
