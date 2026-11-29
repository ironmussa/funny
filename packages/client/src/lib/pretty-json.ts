import { Result } from 'neverthrow';

const JSON_FENCE_LANGUAGES = new Set(['', 'json', 'jsonc']);

const reindent = Result.fromThrowable(
  (text: string): string => JSON.stringify(JSON.parse(text), null, 2),
  () => null,
);

/**
 * Indents a fenced block that holds JSON written on one line, so a long
 * object (an agent's structured decision, a payload) reads as JSON instead of
 * one line that scrolls sideways. Returns `null` when the block is left as it
 * is: another language, already on several lines (the author's layout wins),
 * not an object or array, or not valid JSON (e.g. still streaming).
 */
export function prettyJsonFence(language: string, source: string): string | null {
  if (!JSON_FENCE_LANGUAGES.has(language.trim().toLowerCase())) return null;
  const text = source.trim();
  if (text.includes('\n')) return null;
  const first = text[0];
  if (first !== '{' && first !== '[') return null;
  return reindent(text).unwrapOr(null);
}
