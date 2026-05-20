function pad(value) {
  return String(value).padStart(2, '0');
}

function localDateFromString(value) {
  if (!isValidDateString(value)) return null;
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getTodayDateString() {
  const date = new Date();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function getTomorrowDateString() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDateInput(value) {
  if (!value) return '';
  if (isValidDateString(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isValidDateString(value) {
  const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

export function parseDateInput(value) {
  const date = localDateFromString(value);
  return date ? formatDateInput(value) : null;
}

export function isPastDate(value) {
  const date = localDateFromString(formatDateInput(value));
  if (!date) return false;
  const today = localDateFromString(getTodayDateString());
  return date.getTime() < today.getTime();
}

export function normalizeTaskDueDate(value) {
  const formatted = formatDateInput(value);
  if (!formatted || !isValidDateString(formatted) || isPastDate(formatted)) return null;
  return formatted;
}

export function formatTimeInput(value) {
  const digits = String(value ?? '').replace(/[^0-9]/g, '').slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

export function isValidTimeString(value) {
  const match = String(value ?? '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

export function parseTimeInput(value) {
  const formatted = formatTimeInput(value);
  return isValidTimeString(formatted) ? formatted : null;
}

export function isPastDateTime(dateValue, timeValue) {
  const date = localDateFromString(formatDateInput(dateValue));
  const time = parseTimeInput(timeValue);
  if (!date || !time) return false;
  const [hour, minute] = time.split(':').map(Number);
  date.setHours(hour, minute, 0, 0);
  return date.getTime() < Date.now();
}

export function formatDisplayDate(dateValue) {
  const formatted = formatDateInput(dateValue);
  if (!formatted) return null;
  if (formatted === getTodayDateString()) return 'Due today';
  if (formatted === getTomorrowDateString()) return 'Tomorrow';

  const date = localDateFromString(formatted);
  const today = localDateFromString(getTodayDateString());
  const diffDays = Math.round((date.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays > 1 && diffDays <= 7) return 'This week';
  return formatted;
}

export function formatDisplayTime(timeValue) {
  return parseTimeInput(timeValue);
}

export function getUpcomingDateOptions(days = 14) {
  const options = [];
  const date = new Date();
  for (let i = 0; i < days; i += 1) {
    const next = new Date(date);
    next.setDate(date.getDate() + i);
    const value = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
    options.push({
      value,
      label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : next.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }),
    });
  }
  return options;
}
