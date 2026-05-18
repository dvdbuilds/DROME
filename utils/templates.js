export const BREAKDOWN_TEMPLATES = {
  writing: [
    'Open the document',
    'Read the last thing you wrote',
    'Write one sentence - anything',
    'Write two more sentences',
    'Keep going for 10 minutes',
  ],
  communication: [
    'Open your email/messages',
    'Type the recipient',
    'Write one sentence',
    'Send it or save as draft',
  ],
  errand: [
    'Identify the first physical step',
    'Do just that one step',
    'Note what comes next',
  ],
  study: [
    'Get your materials in front of you',
    'Read just the first page or section',
    'Write one thing you already know',
    'Set a 15-min timer and read',
  ],
  generic: [
    'Open whatever tool this needs',
    'Define what done looks like',
    'Do the very first action',
    'Set a 5-min timer and start',
  ],
};

const CATEGORY_KEYWORDS = {
  writing: ['write', 'draft', 'essay', 'document', 'blog', 'proposal', 'script'],
  communication: ['email', 'message', 'reply', 'call', 'text', 'send', 'dm'],
  errand: ['buy', 'pick up', 'clean', 'laundry', 'groceries', 'errand', 'mail'],
  study: ['study', 'read', 'learn', 'review', 'notes', 'course', 'exam'],
};

export function classifyTaskForTemplate(task = {}) {
  const haystack = `${task.title ?? ''} ${task.category ?? ''} ${task.type ?? ''}`.toLowerCase();

  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (keywords.some((keyword) => haystack.includes(keyword))) {
      return category;
    }
  }

  return 'generic';
}

export function getTemplateSteps(task = {}) {
  const category = classifyTaskForTemplate(task);
  return BREAKDOWN_TEMPLATES[category] ?? BREAKDOWN_TEMPLATES.generic;
}
