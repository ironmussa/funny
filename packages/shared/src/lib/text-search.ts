/**
 * Text matching used by every user-facing search.
 *
 * The default mode is case- and diacritic-insensitive, so a query such as
 * `nina` matches `Niña`. Case-sensitive callers retain literal substring
 * matching, including accents.
 */

const COMBINING_MARKS = /\p{M}/gu;
const IS_COMBINING_MARK = /^\p{M}$/u;

export interface TextSearchMatch {
  /** UTF-16 offsets in the original text, suitable for String#slice. */
  start: number;
  end: number;
}

export function normalizeSearchText(value: string): string {
  return value.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase();
}

export function includesSearchText(
  haystack: string,
  query: string,
  caseSensitive = false,
): boolean {
  if (caseSensitive) return haystack.includes(query);
  return normalizeSearchText(haystack).includes(normalizeSearchText(query));
}

/**
 * Finds all non-overlapping matches and returns offsets into the original
 * string. The mapping keeps combining marks with their base character, so a
 * match for `cafe` highlights the complete `café` in either composed or
 * decomposed Unicode input.
 */
export function findTextSearchMatches(
  haystack: string,
  query: string,
  caseSensitive = false,
): TextSearchMatch[] {
  if (!query) return [];

  if (caseSensitive) return findLiteralMatches(haystack, query);

  const needle = normalizeSearchText(query);
  if (!needle) return [];

  const { text, starts, ends } = foldWithOffsets(haystack, Infinity);
  const matches: TextSearchMatch[] = [];
  let from = 0;
  while (true) {
    const index = text.indexOf(needle, from);
    if (index === -1) return matches;
    matches.push({ start: starts[index], end: ends[index + needle.length - 1] });
    from = index + needle.length;
  }
}

/**
 * The first of {@link findTextSearchMatches}, for a list that shows one per
 * text. The offsets are the slow part, so they are worked out up to the match
 * only: a match at the start of a long text does not go through all of it.
 */
export function findFirstTextSearchMatch(
  haystack: string,
  query: string,
  caseSensitive = false,
): TextSearchMatch | undefined {
  if (caseSensitive) {
    const start = query ? haystack.indexOf(query) : -1;
    return start === -1 ? undefined : { start, end: start + query.length };
  }
  const needle = normalizeSearchText(query);
  const index = needle ? normalizeSearchText(haystack).indexOf(needle) : -1;
  if (index >= 0) {
    const { text, starts, ends } = foldWithOffsets(haystack, index + needle.length);
    if (text.indexOf(needle) === index) {
      return { start: starts[index], end: ends[index + needle.length - 1] };
    }
  }
  // Not there, or a sigma: it folds by its place in the word, so read alone it
  // may give the other form. The whole text decides.
  return findTextSearchMatches(haystack, query)[0];
}

/**
 * The folded text of `haystack`, up to at least `length` units, with the range
 * of the source character each unit comes from.
 */
function foldWithOffsets(haystack: string, length: number) {
  const normalized: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;

  while (offset < haystack.length && normalized.length < length) {
    const start = offset;
    const first = String.fromCodePoint(haystack.codePointAt(offset)!);
    offset += first.length;

    // Include any following combining marks in this source-character range.
    while (offset < haystack.length) {
      const next = String.fromCodePoint(haystack.codePointAt(offset)!);
      if (!IS_COMBINING_MARK.test(next)) break;
      offset += next.length;
    }

    const folded = normalizeSearchText(haystack.slice(start, offset));
    for (let i = 0; i < folded.length; i++) {
      normalized.push(folded[i]);
      starts.push(start);
      ends.push(offset);
    }
  }

  return { text: normalized.join(''), starts, ends };
}

function findLiteralMatches(haystack: string, query: string): TextSearchMatch[] {
  const matches: TextSearchMatch[] = [];
  let from = 0;
  while (true) {
    const start = haystack.indexOf(query, from);
    if (start === -1) return matches;
    matches.push({ start, end: start + query.length });
    from = start + query.length;
  }
}
