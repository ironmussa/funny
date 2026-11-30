/**
 * The words of a list search, lowercased, with a leading `#` dropped (`#8`
 * finds item 8).
 */
export function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^#/, ''))
    .filter(Boolean);
}

/**
 * True when every word of `text` appears somewhere in `fields`, as any part of
 * a word: `gemi` finds "Gemini". The review-pane lists (issues, pull requests,
 * workflow runs) filter their loaded rows with it while the user types.
 */
export function fieldsMatchText(fields: readonly (string | null | undefined)[], text: string) {
  const words = searchWords(text);
  if (words.length === 0) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}
