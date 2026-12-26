// The check of `.funny/automations/old-issues.yaml`: open issues that look solved,
// repeated or forgotten, one line of JSON each.
//
//   bun scripts/old-issues.ts
//
// Three kinds of finding, in this order:
//   solved-issue:#<number>        commits on this branch, newer than the issue, name it
//   similar-issues:#<a>+#<b>      two issues whose titles say nearly the same
//   stale-issue:#<number>         nothing happened on it for two months
//
// Anybody can write an issue: only the text of people with write access, and of apps
// installed on the repository, is printed. The issue that groups an automation's own
// issues stays open on purpose and is left out.
// Fails without access to GitHub, or without the whole history.

import { dayOf, daysAgo } from './lib/abbacchio-query';
import { commitsIn, type Commit } from './lib/git-history';
import { isTrusted, repoNodes, type Author } from './lib/github-read';

const STALE_DAYS = 60;
/** Someone said that it waits for something outside. */
const ON_HOLD_DAYS = 90;
const ON_HOLD = 'on-hold';

const SIMILARITY = 0.6;
const MIN_WORDS = 4;

const MAX_COMMITS = 5;
/** The agent gets 3,500 characters of a finding. */
const MAX_BODY = 1_800;

export interface Issue extends Author {
  number: number;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  labels: { nodes: { name: string }[] };
}

const isGroup = (issue: Issue) => issue.author?.type === 'Bot' && /^Automation: /.test(issue.title);

const describe = (issue: Issue, maxBody: number) =>
  isTrusted(issue)
    ? { title: issue.title, body: issue.body.slice(0, maxBody) }
    : { title: 'not shown: its author has no write access' };

/** A subject names the issue it is about; in a body, a closing word or `(#12)` does. */
const names = ({ subject, body }: Commit, issue: number) =>
  new RegExp(`#${issue}(?!\\d)`).test(subject) ||
  new RegExp(
    `(?:\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? #${issue}(?!\\d)|\\(#${issue}\\))`,
    'i',
  ).test(body);

const COMMON = new Set(
  'the and for from with that this has have not but its are was one all any still'.split(' '),
);
const wordsOf = (title: string) =>
  new Set(
    (title.toLowerCase().match(/[a-z][a-z\d-]{2,}/g) ?? []).filter((word) => !COMMON.has(word)),
  );

/** How much two titles share, from 0 to 1. */
export function similarity(a: string, b: string): number {
  const [left, right] = [wordsOf(a), wordsOf(b)];
  if (Math.min(left.size, right.size) < MIN_WORDS) return 0;
  return left.intersection(right).size / left.union(right).size;
}

/** The findings: what looks solved, then what looks repeated, then what is old. */
export function issueFindings(open: readonly Issue[], commits: readonly Commit[]): string[] {
  const issues = open.filter((issue) => !isGroup(issue)).toSorted((a, b) => a.number - b.number);
  const solved = issues.flatMap((issue) => {
    const about = commits.filter(
      (commit) => commit.at > Date.parse(issue.createdAt) && names(commit, issue.number),
    );
    if (about.length === 0) return [];
    return {
      id: `solved-issue:#${issue.number}`,
      commits: about
        .slice(0, MAX_COMMITS)
        .map(({ sha, at, subject }) => `${sha} ${dayOf(at)} ${subject}`),
      ...describe(issue, MAX_BODY),
    };
  });
  const similar = issues.flatMap((issue, at) =>
    issues.slice(at + 1).flatMap((other) =>
      similarity(issue.title, other.title) < SIMILARITY
        ? []
        : {
            id: `similar-issues:#${issue.number}+#${other.number}`,
            first: describe(issue, MAX_BODY / 2),
            second: describe(other, MAX_BODY / 2),
          },
    ),
  );
  const isSolved = new Set(solved.map(({ id }) => id));
  const stale = issues
    .filter((issue) => {
      const isOnHold = issue.labels.nodes.some(({ name }) => name === ON_HOLD);
      const limit = daysAgo(isOnHold ? ON_HOLD_DAYS : STALE_DAYS);
      return Date.parse(issue.updatedAt) < limit && !isSolved.has(`solved-issue:#${issue.number}`);
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.number - b.number)
    .map((issue) => ({
      id: `stale-issue:#${issue.number}`,
      lastActivity: issue.updatedAt.slice(0, 10),
      labels: issue.labels.nodes.map(({ name }) => name),
      ...describe(issue, MAX_BODY),
    }));
  return [...solved, ...similar, ...stale].map((finding) => JSON.stringify(finding));
}

if (import.meta.main) {
  const commits = commitsIn('HEAD');
  const issues = await repoNodes<Issue>(`list: issues(states: OPEN, first: 100, after: $endCursor) {
    nodes { number title body createdAt updatedAt authorAssociation author { type: __typename }
      labels(first: 20) { nodes { name } } }
    pageInfo { hasNextPage endCursor } }`);
  for (const finding of issueFindings(issues, commits)) console.log(finding);
}
