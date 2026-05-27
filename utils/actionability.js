const BIG_PURCHASE_TERMS = [
  'laptop',
  'phone',
  'car',
  'house',
  'apartment',
  'computer',
  'tablet',
  'camera',
  'tuition',
  'school fees',
];

function taskText(taskOrText) {
  return String(
    typeof taskOrText === 'string'
      ? taskOrText
      : taskOrText?.title ?? taskOrText?.name ?? taskOrText?.text ?? '',
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedText(taskOrText) {
  return taskText(taskOrText).toLowerCase();
}

function hasAny(text, patterns) {
  return patterns.some((pattern) => pattern.test(text));
}

export function getActionabilityPrompt(reason) {
  switch (reason) {
    case 'too_vague':
      return "What's one clear action you can take?";
    case 'waiting_on_someone':
      return 'What can you do while you wait?';
    case 'requires_money':
      return "What's the next step that doesn't require spending yet?";
    case 'requires_location':
      return "What's the next step you can take before going there?";
    case 'too_large':
      return "What's the smallest visible part?";
    case 'needs_decision':
      return "What's one option you can compare first?";
    default:
      return "What's the next small action?";
  }
}

export function getNonActionableReason(taskOrText) {
  const text = normalizedText(taskOrText);
  if (!text) return 'too_vague';

  if (
    hasAny(text, [
      /^fix my life$/,
      /^sort things out$/,
      /^everything$/,
      /^stuff$/,
      /^do better$/,
      /^be productive$/,
      /^get my life together$/,
    ])
  ) {
    return 'too_vague';
  }

  if (
    hasAny(text, [
      /\bwait(?:ing)? for\b/,
      /\buntil .+ repl(?:y|ies)\b/,
      /\bwhen (?:they|he|she|john|jane|[a-z]+) send/,
      /\bafter .+ responds?\b/,
    ])
  ) {
    return 'waiting_on_someone';
  }

  if (
    (/\b(buy|get|pay for|pay)\b/.test(text) && BIG_PURCHASE_TERMS.some((term) => text.includes(term))) ||
    /\bpay school fees\b/.test(text) ||
    /\bget (?:a )?new car\b/.test(text)
  ) {
    return 'requires_money';
  }

  if (
    hasAny(text, [
      /\bget (?:a )?haircut\b/,
      /\bgo to (?:the )?bank\b/,
      /\bvisit (?:the )?office\b/,
      /\bpick up (?:the )?package\b/,
      /\bcollect (?:the )?package\b/,
    ])
  ) {
    return 'requires_location';
  }

  if (
    hasAny(text, [
      /^build (?:an? )?app$/,
      /^finish (?:the )?project$/,
      /^write (?:my )?thesis$/,
      /^study everything$/,
      /^learn programming$/,
      /^launch (?:the )?business$/,
    ])
  ) {
    return 'too_large';
  }

  if (
    hasAny(text, [
      /^decide what to do$/,
      /^choose (?:a |the )?laptop$/,
      /^figure out (?:my )?career$/,
      /^plan (?:my )?life$/,
      /^decide (?:my )?career$/,
    ])
  ) {
    return 'needs_decision';
  }

  return null;
}

export function analyzeTaskActionability(taskOrText) {
  const reason = getNonActionableReason(taskOrText);
  return {
    isActionable: !reason,
    reason,
    confidence: 'rule',
    prompt: reason ? getActionabilityPrompt(reason) : null,
  };
}

export function isTaskActionable(taskOrText) {
  return analyzeTaskActionability(taskOrText).isActionable;
}

export function buildActionableReplacement(originalText, userStep) {
  return {
    title: taskText(userStep),
    original_text: taskText(originalText).slice(0, 160) || null,
  };
}
