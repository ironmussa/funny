// The check of `.funny/automations/abandoned-branches.yaml`: pull requests nobody
// touches and branches nobody needs, one line of JSON each, oldest first.
//
//   bun scripts/abandoned-branches.ts
//
// Three kinds of finding:
//   abandoned-pr:#<number>    open, and nothing happened on it for weeks
//   leftover-branch:<name>    its pull request was merged and the branch is still there
//   abandoned-branch:<name>   no open pull request and no commit for a month
//
// It only reads: a branch is deleted, or a pull request closed, by a person.
// Fails without access to GitHub.

import { daysAgo } from './lib/abbacchio-query';
import { isTrusted, repoNodes, type Author } from './lib/github-read';

const PR_DAYS = 14;
const MERGED_DAYS = 7;
const BRANCH_DAYS = 30;

/** Kept on purpose, with the reason. */
const KEPT: ReadonlyMap<string, string> = new Map([
  ['blood-git-improvement', 'a backup of work that is not to be landed nor deleted'],
]);

export interface PullRequest extends Author {
  number: number;
  title: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  headRefName: string;
  mergeable: string;
  author: { type: string; login: string } | null;
}

export interface Branch {
  name: string;
  target: { oid: string; committedDate: string };
  associatedPullRequests: { nodes: { number: number; state: string; mergedAt: string | null }[] };
}

interface Finding {
  id: string;
  since: string;
}

const isBefore = (date: string, limit: number) => Date.parse(date) < limit;

/** Dependabot rebases its pull requests each time the base moves: that is nobody's work. */
const lastWork = (pr: PullRequest) =>
  pr.author?.login === 'dependabot' ? pr.createdAt : pr.updatedAt;

function branchFinding(branch: Branch): Finding | undefined {
  const { name, target } = branch;
  const pullRequests = branch.associatedPullRequests.nodes;
  if (KEPT.has(name) || pullRequests.some(({ state }) => state === 'OPEN')) return undefined;
  const commit = target.oid.slice(0, 9);
  const merged = pullRequests.find(({ mergedAt }) => mergedAt !== null);
  // Commits after the merge are work the merge does not have.
  if (merged?.mergedAt && Date.parse(target.committedDate) <= Date.parse(merged.mergedAt)) {
    return isBefore(merged.mergedAt, daysAgo(MERGED_DAYS))
      ? {
          id: `leftover-branch:${name}`,
          since: merged.mergedAt.slice(0, 10),
          ...{ mergedIn: `#${merged.number}`, commit },
        }
      : undefined;
  }
  if (!isBefore(target.committedDate, daysAgo(BRANCH_DAYS))) return undefined;
  const closed = pullRequests.map(({ number }) => `#${number}`);
  return {
    id: `abandoned-branch:${name}`,
    since: target.committedDate.slice(0, 10),
    ...{ pullRequests: closed, commit },
  };
}

/** The findings, oldest first. */
export function abandonedFindings(
  pullRequests: readonly PullRequest[],
  branches: readonly Branch[],
): string[] {
  const findings: Finding[] = pullRequests
    .values()
    .filter((pr) => isBefore(lastWork(pr), daysAgo(PR_DAYS)))
    .map((pr) => ({
      id: `abandoned-pr:#${pr.number}`,
      since: lastWork(pr).slice(0, 10),
      title: isTrusted(pr) ? pr.title : 'not shown: its author has no write access',
      branch: isTrusted(pr) ? pr.headRefName : undefined,
      isDraft: pr.isDraft,
      hasConflicts: pr.mergeable === 'CONFLICTING',
    }))
    .toArray();
  findings.push(...branches.flatMap((branch) => branchFinding(branch) ?? []));
  return findings
    .sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));
}

if (import.meta.main) {
  const [pullRequests, branches] = await Promise.all([
    repoNodes<PullRequest>(`list: pullRequests(states: OPEN, first: 100, after: $endCursor) {
      nodes { number title isDraft createdAt updatedAt headRefName mergeable authorAssociation
        author { type: __typename login } }
      pageInfo { hasNextPage endCursor } }`),
    repoNodes<Branch>(`list: refs(refPrefix: "refs/heads/", first: 100, after: $endCursor) {
      nodes { name target { oid ... on Commit { committedDate } }
        associatedPullRequests(first: 10, orderBy: { field: CREATED_AT, direction: DESC }) {
          nodes { number state mergedAt } } }
      pageInfo { hasNextPage endCursor } }`),
  ]);
  const work = branches.filter(({ name }) => name !== 'master');
  if (work.length === branches.length) throw new Error('GitHub listed no master branch');
  for (const finding of abandonedFindings(pullRequests, work)) console.log(finding);
}
