/**
 * The issues that the `## Blocked by` section of an issue's text names (issue
 * #798). The factory waits only for the tracker's own relation; the text tells
 * a member which of its names are missing from it, and never holds a run. Pure.
 *
 * @domain subdomain: Issue Factory
 * @domain type: domain-service
 * @domain layer: domain
 */

import {
  withoutCodeSpans,
  type FactoryIssueDetail,
  type FactoryRepoReader,
} from '../host/index.js';

/** At most this many named issues are looked at: the text is anyone's. */
export const MAX_NAMED_BLOCKERS = 50;

const FENCE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const BLOCKED_BY = /^blocked by:?(?:[ \t]+#+)?[ \t]*$/i;
/** The line under a paragraph that makes it a heading of level 1 (`=`) or 2 (`-`). */
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
/** A line that starts a paragraph, not a list item, a quote or a heading. */
const PARAGRAPH = /^ {0,3}(?!(?:[-*+>]|#{1,6}|\d{1,9}[.)])(?:[ \t]|$))\S/;
const LINK = /\[[^\][\n]*\]\((https?:[^()\s]+)\)/g;
/** `#N`, or `owner/repo#N`; not the end of a word, a path or an entity. */
const REFERENCE = /(?<![\w/&.\\-])([\w.-]+\/[\w.-]+)?#(\d{1,9})(?!\w)/g;

/** The lines of `body` outside its fenced code blocks; one left open runs to the end, as it is shown. */
function linesOutsideFences(body: string): string[] {
  const kept: string[] = [];
  let open: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const [, fence = '', rest = ''] = FENCE.exec(line) ?? [];
    if (open !== null) {
      if (fence.startsWith(open) && !rest.trim()) open = null;
    } else if (fence && !(fence.startsWith('`') && rest.includes('`'))) {
      open = fence;
    } else {
      kept.push(line);
    }
  }
  return kept;
}

/** The text under each `## Blocked by` heading, up to the next heading of level 1 or 2. */
function blockedBySection(body: string): string {
  const lines = withoutCodeSpans(linesOutsideFences(body).join('\n')).split('\n');
  const section: string[] = [];
  let inside = false;
  lines.forEach((line, index) => {
    const [, marks = '', title = ''] = HEADING.exec(line) ?? [];
    if (marks.length === 1 || marks.length === 2) {
      inside = marks.length === 2 && BLOCKED_BY.test(title);
    } else if (PARAGRAPH.test(line) && UNDERLINE.test(lines[index + 1] ?? '')) {
      inside = false;
    } else if (inside) {
      section.push(line);
    }
  });
  return section.join('\n');
}

/** `text` with the address of each issue of the same tracker as `url` written as `#N`. */
function addressesAsReferences(text: string, url: string): string {
  const [, issues] = /^(.+\/)\d+$/.exec(url) ?? [];
  if (!issues) return text;
  const prefix = issues.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(?<!\\w)${prefix}(\\d{1,9})(?!\\w)(?:#[\\w-]*)?`, 'gi'), ' #$1 ');
}

/**
 * The other issues of `repo` that the issue's `## Blocked by` section names,
 * each once, in order, at most `MAX_NAMED_BLOCKERS`. A reference outside the
 * section, in code or to another repository does not count.
 */
export function namedBlockers(
  issue: Pick<FactoryIssueDetail, 'number' | 'url' | 'body'> & Pick<FactoryRepoReader, 'repo'>,
): number[] {
  // A link counts by where it leads, not by the text it shows.
  const section = blockedBySection(issue.body ?? '').replace(LINK, ' $1 ');
  const named = new Set<number>();
  for (const [, repo, digits] of addressesAsReferences(section, issue.url).matchAll(REFERENCE)) {
    const number = Number(digits);
    const elsewhere = repo !== undefined && repo.toLowerCase() !== issue.repo.toLowerCase();
    if (!elsewhere && number > 0 && number !== issue.number) named.add(number);
  }
  return [...named].slice(0, MAX_NAMED_BLOCKERS);
}
