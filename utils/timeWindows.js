export const TIME_WINDOWS = {
  morning: { start: 5, end: 12, label: 'Morning' },
  afternoon: { start: 12, end: 17, label: 'Afternoon' },
  evening: { start: 17, end: 21, label: 'Evening' },
  night: { start: 21, end: 5, label: 'Night' },
  anytime: { start: null, end: null, label: 'Anytime' },
};

function hourFromTime(value) {
  if (!value) {
    return null;
  }
  const [hour] = String(value).split(':').map((part) => Number.parseInt(part, 10));
  return Number.isFinite(hour) ? hour : null;
}

function inWindow(hour, window) {
  if (!window || window.start === null) {
    return true;
  }
  if (window.start < window.end) {
    return hour >= window.start && hour < window.end;
  }
  return hour >= window.start || hour < window.end;
}

export function getCurrentTimeWindow(date = new Date()) {
  const hour = date.getHours();
  return (
    Object.entries(TIME_WINDOWS).find(
      ([key, window]) => key !== 'anytime' && inWindow(hour, window),
    )?.[0] ?? 'anytime'
  );
}

export function isWithinPreferredTime(item, date = new Date()) {
  const preferred = String(item?.preferred_time ?? 'anytime').toLowerCase();
  if (!preferred || preferred === 'anytime' || preferred === 'exact') {
    return true;
  }
  return inWindow(date.getHours(), TIME_WINDOWS[preferred]);
}

export function minutesUntilExactTime(item, date = new Date()) {
  const exact = item?.due_time ?? item?.scheduled_time;
  const hour = hourFromTime(exact);
  if (hour === null) {
    return null;
  }

  const [, minutePart = '0'] = String(exact).split(':');
  const minute = Number.parseInt(minutePart, 10);
  const target = new Date(date);
  target.setHours(hour, Number.isFinite(minute) ? minute : 0, 0, 0);

  return Math.round((target.getTime() - date.getTime()) / 60000);
}

export function getTimePreferenceScore(item, date = new Date(), userProfile = null) {
  const minutesUntil = minutesUntilExactTime(item, date);
  if (minutesUntil !== null) {
    if (minutesUntil >= 0 && minutesUntil <= 90) {
      return { score: 0.8, reason: 'Scheduled soon' };
    }
    if (minutesUntil < 0 && minutesUntil >= -180) {
      return { score: 0.65, reason: 'Due today' };
    }
    if (minutesUntil < -180) {
      return { score: 0.3, reason: 'Due today' };
    }
    return { score: -0.15, reason: null };
  }

  const preferred = String(item?.preferred_time ?? 'anytime').toLowerCase();
  if (preferred && preferred !== 'anytime') {
    return isWithinPreferredTime(item, date)
      ? { score: 0.45, reason: 'Good fit for this time' }
      : { score: -0.25, reason: null };
  }

  const currentHour = date.getHours();
  const peakHours = userProfile?.peak_hours;
  if (Array.isArray(peakHours) && peakHours.map(Number).includes(currentHour)) {
    return { score: 0.35, reason: 'Usually works better around now' };
  }

  return { score: 0.08, reason: 'Flexible timing' };
}

export function getSmartSurfacingWindow(item, userProfile = null) {
  const exact = item?.due_time ?? item?.scheduled_time;
  if (exact) {
    return { type: 'exact', value: exact };
  }

  const preferred = String(item?.preferred_time ?? 'anytime').toLowerCase();
  if (preferred && preferred !== 'anytime') {
    return { type: 'preferred', value: preferred, window: TIME_WINDOWS[preferred] };
  }

  const peakHours = userProfile?.peak_hours;
  if (Array.isArray(peakHours) && peakHours.length > 0) {
    return { type: 'behavioral', value: peakHours.map(Number).filter(Number.isFinite) };
  }

  return { type: 'flexible', value: 'anytime' };
}
