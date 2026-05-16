import nlp from 'compromise';

/**
 * Lightweight on-device NLP helpers (compromise).
 * Use for quick parsing; route heavy reasoning to server-side AI later.
 */
export function parseNaturalText(input: string) {
  return nlp(input);
}
