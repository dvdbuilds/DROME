const BLOCKED_PATTERNS = [
  /\bdrink water\b/i,
  /\bsleep\b/i,
  /\brest\b/i,
  /\bworkout\b/i,
  /\bread\s+(?:page|chapter|\d+)/i,
  /\brelax\b/i,
];

function confidenceBucket(confidence) {
  if (confidence >= 0.9) return 'high';
  if (confidence >= 0.75) return 'medium';
  return 'low';
}

function normalizeTitle(task) {
  return String(task?.title ?? task ?? '').trim();
}

function safeSuggestion(title, confidence, reason) {
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle || cleanTitle.length > 80) return null;
  return {
    title: cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1),
    confidence,
    confidence_bucket: confidenceBucket(confidence),
    reason,
    source: 'rule_based',
  };
}

export function suggestFollowUpTaskRuleBased(completedTask) {
  const title = normalizeTitle(completedTask);
  const lower = title.toLowerCase();
  if (!title || BLOCKED_PATTERNS.some((pattern) => pattern.test(lower))) {
    return null;
  }

  const giftMatch = lower.match(/\bbuy\s+(?:a\s+)?gift\s+for\s+([a-z][a-z' -]{1,40})\b/i);
  if (giftMatch) {
    return safeSuggestion(`Give ${giftMatch[1].trim()} the gift`, 0.92, 'gift_handoff');
  }

  const buyForMatch = lower.match(/\bbuy\s+(.{2,40})\s+for\s+([a-z][a-z' -]{1,40})\b/i);
  if (buyForMatch) {
    return safeSuggestion(`Give ${buyForMatch[2].trim()} the ${buyForMatch[1].trim()}`, 0.82, 'handoff');
  }

  if (/\b(?:write|draft)\s+(?:an?\s+)?email\b/i.test(lower)) {
    return safeSuggestion('Send the email', 0.86, 'send_draft');
  }

  if (/\bdownload\s+(?:the\s+)?form\b/i.test(lower)) {
    return safeSuggestion('Fill the form', 0.82, 'form_next_step');
  }

  if (/\bfinish\s+(?:my\s+)?cv\b/i.test(lower)) {
    return safeSuggestion('Send CV to one place', 0.8, 'cv_next_step');
  }

  if (/\bfinish\s+(?:the\s+)?report\b/i.test(lower) && /\b(submit|send|due|deadline)\b/i.test(lower)) {
    return safeSuggestion('Submit the report', 0.78, 'report_submit');
  }

  if (/\bbook\s+(?:an?\s+)?appointment\b/i.test(lower) && (completedTask?.due_date || completedTask?.due_time)) {
    return safeSuggestion('Attend the appointment', 0.76, 'appointment_next_step');
  }

  if (/\bwash\s+(?:the\s+)?clothes\b/i.test(lower)) {
    return safeSuggestion('Dry or fold the clothes', 0.8, 'laundry_next_step');
  }

  if (/\bcook\s+(?:food|dinner|lunch|breakfast|meal)\b/i.test(lower)) {
    return safeSuggestion('Serve the food', 0.76, 'food_next_step');
  }

  return null;
}

export function shouldShowFollowUpSuggestion(suggestion) {
  return Boolean(suggestion?.title && Number(suggestion.confidence) >= 0.75);
}

export function suggestFollowUpTask(completedTask, context = {}) {
  const suggestion = suggestFollowUpTaskRuleBased(completedTask);
  if (!shouldShowFollowUpSuggestion(suggestion)) return null;
  return {
    ...suggestion,
    source_task_category: completedTask?.category ?? context.category ?? 'generic',
  };
}
