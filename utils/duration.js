import { getTimePreferenceScore } from './timeWindows';

function parseDifficulty(difficulty) {
  const parsed = Number.parseInt(String(difficulty ?? 3), 10);
  if (Number.isNaN(parsed)) {
    return 3;
  }
  return Math.min(5, Math.max(1, parsed));
}

function includesAny(text, words) {
  return words.some((word) => text.includes(word));
}

function historyEstimate(item, userProfile) {
  const category = item?.category;
  const categoryDurations = userProfile?.category_duration_minutes;
  if (category && categoryDurations && Number(categoryDurations[category]) > 0) {
    return Number(categoryDurations[category]);
  }

  const average = userProfile?.avg_completion_minutes ?? userProfile?.avg_session_minutes;
  return Number(average) > 0 ? Number(average) : null;
}

export function getEstimatedMinutes(item, userProfile = null) {
  const explicit = Number(item?.estimated_minutes);
  if (Number.isFinite(explicit) && explicit > 0) {
    return { minutes: Math.round(explicit), confidence: 'explicit' };
  }

  const title = String(item?.title ?? '').toLowerCase();
  const category = String(item?.category ?? '').toLowerCase();
  const difficulty = parseDifficulty(item?.difficulty);
  const historical = historyEstimate(item, userProfile);

  let minutes = item?.type === 'rhythm_instance' ? 15 : 20;
  let confidence = 'inferred_low';

  if (includesAny(title, ['reply', 'text', 'email', 'message', 'call'])) {
    minutes = 10;
    confidence = 'inferred_high';
  } else if (
    includesAny(title, ['apply', 'application', 'assignment', 'report', 'study', 'research'])
  ) {
    minutes = 55;
    confidence = 'inferred_medium';
  } else if (includesAny(title, ['clean', 'workout', 'cook', 'prepare', 'review'])) {
    minutes = 35;
    confidence = 'inferred_medium';
  }

  if (category === 'communication') minutes = Math.min(minutes, 15);
  if (category === 'study' || category === 'learning') minutes = Math.max(minutes, 30);
  if (category === 'health' || category === 'exercise') minutes = Math.max(minutes, 25);
  if (category === 'routine' || category === 'errand') minutes = Math.min(Math.max(minutes, 15), 35);

  minutes += (difficulty - 3) * 10;

  if (historical) {
    minutes = minutes * 0.7 + historical * 0.3;
    confidence = confidence === 'inferred_low' ? 'inferred_medium' : confidence;
  }

  return {
    minutes: Math.max(5, Math.min(120, Math.round(minutes / 5) * 5)),
    confidence,
  };
}

export function getDurationFitScore(item, context = {}) {
  const { minutes } = getEstimatedMinutes(item, context.userProfile);
  const momentum = Number(context.momentum ?? context.session?.momentum ?? 50);
  const consecutiveSkips = Number(
    context.consecutiveSkips ?? context.session?.consecutiveSkips ?? 0,
  );
  const currentHour = Number(context.currentHour ?? new Date().getHours());
  const peakHours = context.userProfile?.peak_hours;
  const isPeakHour = Array.isArray(peakHours) && peakHours.map(Number).includes(currentHour);
  const isCritical = item?.importance === 'critical';
  const dueAt = item?.due_date ?? item?.next_due_at;
  const isUrgent = dueAt ? new Date(dueAt).getTime() <= Date.now() : false;
  const timeFit = getTimePreferenceScore(item, new Date(), context.userProfile);

  let score = 0;
  let reason = null;

  if (minutes <= 15) {
    score += momentum < 45 || consecutiveSkips >= 2 ? 0.75 : 0.35;
    reason = minutes <= 5 ? 'Small enough to start' : 'Fits a short window';
  } else if (minutes <= 45) {
    score += momentum >= 45 ? 0.35 : 0;
  } else {
    score += isPeakHour && momentum >= 55 ? 0.35 : -0.35;
    reason = consecutiveSkips >= 2 ? 'Break this down first' : 'Needs more time';
  }

  if (isCritical || isUrgent) {
    score += 0.55;
  }

  score += timeFit.score;
  reason = timeFit.reason ?? reason;

  if (minutes <= 10 && momentum >= 70 && !isCritical && !isUrgent) {
    score -= 0.2;
  }

  return {
    score,
    minutes,
    reason,
    suggestBreakdown: minutes >= 60 && (momentum < 50 || consecutiveSkips >= 2),
  };
}
