/**
 * The words of a list search, with a leading `#` dropped (`#8` finds item 8),
 * lowercased unless the search matches case (the search bar's Aa toggle).
 */
export function searchWords(text: string, caseSensitive = false): string[] {
  return (caseSensitive ? text : text.toLowerCase())
    .split(/\s+/)
    .map((word) => word.replace(/^#/, ''))
    .filter(Boolean);
}

/**
 * True when every word of `text` appears somewhere in `fields`, as any part of
 * a word: `gemi` finds "Gemini" (not with `caseSensitive`, the Aa toggle). The
 * review-pane lists (issues, pull requests, workflow runs) filter their loaded
 * rows with it while the user types.
 */
export function fieldsMatchText(
  fields: readonly (string | null | undefined)[],
  text: string,
  caseSensitive = false,
) {
  const words = searchWords(text, caseSensitive);
  if (words.length === 0) return true;
  const joined = fields.filter(Boolean).join(' ');
  const haystack = caseSensitive ? joined : joined.toLowerCase();
  return words.every((word) => haystack.includes(word));
}
