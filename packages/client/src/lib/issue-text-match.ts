import type { EnrichedGitHubIssue } from '@funny/shared';
import { findTextSearchMatches, type TextSearchMatch } from '@funny/shared/lib/text-search';

import { fieldsMatchText, searchWords } from '@/lib/list-text-match';

/**
 * True when every word of `text` appears somewhere in the issue's number,
 * title, labels or author, as any part of a word: `gemi` finds "Gemini".
 * It filters the loaded issues while the user types.
 */
export function issueMatchesText(
  issue: Pick<EnrichedGitHubIssue, 'number' | 'title' | 'labels' | 'user'>,
  text: string,
  caseSensitive = false,
): boolean {
  return fieldsMatchText(
    [
      String(issue.number),
      issue.title,
      ...issue.labels.map((label) => label.name),
      issue.user?.login,
    ],
    text,
    caseSensitive,
  );
}

/**
 * Where the words of `text` are in an issue's title, as ranges for
 * `HighlightText`: sorted, with overlapping ones joined.
 */
export function issueTitleHighlights(
  title: string,
  text: string,
  caseSensitive = false,
): TextSearchMatch[] {
  const found = searchWords(text, caseSensitive)
    .flatMap((word) => findTextSearchMatches(title, word, caseSensitive))
    .sort((a, b) => a.start - b.start);
  const ranges: TextSearchMatch[] = [];
  for (const match of found) {
    const last = ranges.at(-1);
    if (last && match.start <= last.end) last.end = Math.max(last.end, match.end);
    else ranges.push({ ...match });
  }
  return ranges;
}
