import type { EnrichedGitHubIssue } from '@funny/shared';
import { findTextSearchMatches, type TextSearchMatch } from '@funny/shared/lib/text-search';

/** The words of a search, lowercased, with a leading `#` dropped (`#8` finds issue 8). */
function searchWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^#/, ''))
    .filter(Boolean);
}

/**
 * True when every word of `text` appears somewhere in the issue's number,
 * title, labels or author, as any part of a word: `gemi` finds "Gemini".
 * It filters the loaded issues while the user types.
 */
export function issueMatchesText(
  issue: Pick<EnrichedGitHubIssue, 'number' | 'title' | 'labels' | 'user'>,
  text: string,
): boolean {
  const words = searchWords(text);
  if (words.length === 0) return true;
  const haystack = [
    String(issue.number),
    issue.title,
    ...issue.labels.map((label) => label.name),
    issue.user?.login ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * Where the words of `text` are in an issue's title, as ranges for
 * `HighlightText`: sorted, with overlapping ones joined.
 */
export function issueTitleHighlights(title: string, text: string): TextSearchMatch[] {
  const found = searchWords(text)
    .flatMap((word) => findTextSearchMatches(title, word))
    .sort((a, b) => a.start - b.start);
  const ranges: TextSearchMatch[] = [];
  for (const match of found) {
    const last = ranges.at(-1);
    if (last && match.start <= last.end) last.end = Math.max(last.end, match.end);
    else ranges.push({ ...match });
  }
  return ranges;
}
