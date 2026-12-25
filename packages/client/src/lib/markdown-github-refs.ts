/**
 * References to a GitHub issue or pull request in a rendered message: `#716`
 * written as text, or a link whose text only names the item (`#716`,
 * `PR #716`, the bare URL). The message shows them as funny's PR / issue chip.
 */

export interface GitHubRef {
  number: number;
  /** `owner/repo` (lower case) a link names; absent for a `#N` of the thread's own repository. */
  repo?: string;
}

/** An item's own page; a deeper URL (a comment, the files tab) says more than its number. */
const ITEM_URL =
  /^https?:\/\/(?:www\.)?github\.com\/([^/\s?#]+\/[^/\s?#]+)\/(?:pull|issues)\/([1-9]\d*)\/?$/i;

/** Link text that only names the item; any other text is a title worth keeping. */
const REF_LINK_TEXT = /^(?:(?:PR|MR|pull request|issue)\s*)?(?:[\w.-]+\/[\w.-]+)?#\d+$/i;

/** `#N` standing alone: not part of a word, a path anchor, an HTML entity or a decimal. */
const BARE_REF = /(?<![\w&#-])#([1-9]\d{0,6})(?![\w-]|\.\d)/g;

const ITEM_WORD = /\b(?:PRs?|MRs?|pull requests?|issues?)\b/i;

/** The item a link stands for, or null when it is another link or has its own text. */
export function githubRefOfLink(href: string | null, text: string | null): GitHubRef | null {
  const match = href ? ITEM_URL.exec(href) : null;
  if (!match) return null;
  const label = (text ?? '').trim();
  if (label !== href && !REF_LINK_TEXT.test(label)) return null;
  return { number: Number(match[2]), repo: match[1].toLowerCase() };
}

/**
 * The `#N` references of a run of prose. A single digit is often a position
 * ("option #1"), so it counts only after a word that names an issue or a PR.
 */
export function findBareGitHubRefs(
  text: string,
): Array<{ start: number; end: number; number: number }> {
  return Array.from(text.matchAll(BARE_REF), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    number: Number(match[1]),
  })).filter(({ start, number }) => number > 9 || ITEM_WORD.test(text.slice(0, start)));
}
