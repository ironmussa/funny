/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The closing reference of a pull request's body (`Closes #N`): what makes the
 * host close the run's issue once the pull request merges into the default
 * branch.
 */

import type { HostRepoRef } from './types.js';

/** What a removed piece of text leaves, so the words around it do not join. */
const REMOVED = '`';

/** A code span on one line, and an HTML comment. One left open is kept as text. */
const CODE_SPAN = /(?<!`)(`+)(?!`)[^`\n]+\1(?!`)/g;
const HTML_COMMENT = /<!--(?:(?!<!--)[\s\S])*?-->/g;

/** The lines of `body` outside its fenced code blocks; a block left open is kept. */
function outsideCodeBlocks(body: string): string {
  const kept: string[] = [];
  /** The open block: what closes it, and where it starts in `kept`. */
  let open: { fence: string; at: number } | null = null;
  for (const line of body.split(/\r?\n/)) {
    const [, fence = '', rest = ''] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    kept.push(line);
    if (!open) {
      if (fence) open = { fence, at: kept.length - 1 };
    } else if (fence.startsWith(open.fence) && !rest.trim()) {
      kept.length = open.at;
      open = null;
    }
  }
  return kept.join('\n');
}

/** `text` without its code spans and HTML comments: nothing in them is a reference. */
export const withoutCodeSpans = (text: string): string =>
  text.replace(CODE_SPAN, REMOVED).replace(HTML_COMMENT, REMOVED);

/**
 * Whether `body` closes issue `issue` of `repo`: a closing word followed by
 * `#N` or `owner/repo#N`. One in code or in an HTML comment does not count, as
 * the host does not act on it. A closing line at the end is always seen, even
 * after a block left open, so it is never added twice.
 */
function closesIssue(body: string, repo: HostRepoRef, issue: number): boolean {
  const text = withoutCodeSpans(outsideCodeBlocks(body));
  const inRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?<![\\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \\t]+(?:${inRepo})?#${issue}(?!\\w)`,
    'i',
  ).test(text);
}

/** `body` with `Closes #issue` on a last line of its own, or null when it already closes the issue. */
export function withClosingReference(
  body: string,
  repo: HostRepoRef,
  issue: number,
): string | null {
  if (closesIssue(body, repo, issue)) return null;
  const line = `Closes #${issue}`;
  return body ? `${body}\n\n${line}` : line;
}
