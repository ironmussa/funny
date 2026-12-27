/**
 * How one issue relates to another: its sub-issues, and its blockers, GitHub's native "blocked by" relation
 * (`GET /repos/{repo}/issues/{n}/dependencies/blocked_by`), read with the
 * caller's repository client and therefore its token.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { GithubCallError, RepoGithub } from './repo-github.js';

/** One issue that blocks another. */
export interface IssueBlocker {
  number: number;
  /** `owner/name` (lowercase) of the blocker's repository; it may differ from the blocked issue's. */
  repo: string;
  /** A blocker of unknown state counts as open: in doubt, the issue waits. */
  open: boolean;
}

interface RestRelatedIssue {
  number: number;
  state?: string;
  /** `https://api.github.com/repos/{owner}/{name}`. */
  repository_url?: string;
}

const PAGE_SIZE = 100;
/** Longer lists of blockers are cut (10 000); one of sub-issues is an error. */
const MAX_PAGES = 100;

const repoOf = (blocker: RestRelatedIssue, fallback: string): string => {
  const match = blocker.repository_url?.match(/\/repos\/([^/]+\/[^/]+)$/);
  return (match?.[1] ?? fallback).toLowerCase();
};

/** Every blocker of issue `number` in `repo`, open or closed. */
export function issueBlockers(
  github: RepoGithub,
  repo: string,
  number: number,
): ResultAsync<IssueBlocker[], GithubCallError> {
  const path = `/repos/${repo}/issues/${number}/dependencies/blocked_by`;
  const page = (
    n: number,
    acc: RestRelatedIssue[],
  ): ResultAsync<RestRelatedIssue[], GithubCallError> =>
    github
      .json<RestRelatedIssue[]>(repo, 'GET', `${path}?per_page=${PAGE_SIZE}&page=${n}`)
      .andThen((items) =>
        items.length < PAGE_SIZE || n >= MAX_PAGES
          ? okAsync([...acc, ...items])
          : page(n + 1, [...acc, ...items]),
      );
  return page(1, []).map((blockers) =>
    blockers.map((b) => ({
      number: b.number,
      repo: repoOf(b, repo),
      open: b.state !== 'closed',
    })),
  );
}

/** The REST id of issue `number` (GitHub's dependency writes take it, not the number). */
function issueId(
  github: RepoGithub,
  repo: string,
  number: number,
): ResultAsync<number, GithubCallError> {
  return github
    .json<{ id: number }>(repo, 'GET', `/repos/${repo}/issues/${number}`)
    .map((issue) => issue.id);
}

/** Make issue `blocker` of `repo` block issue `number` (GitHub's "blocked by"). */
export function addIssueBlocker(
  github: RepoGithub,
  repo: string,
  number: number,
  blocker: number,
): ResultAsync<void, GithubCallError> {
  return issueId(github, repo, blocker).andThen((id) =>
    github
      .json(repo, 'POST', `/repos/${repo}/issues/${number}/dependencies/blocked_by`, {
        issue_id: id,
      })
      .map(() => undefined),
  );
}

/** Issue `blocker` of `repo` no longer blocks issue `number`. */
export function removeIssueBlocker(
  github: RepoGithub,
  repo: string,
  number: number,
  blocker: number,
): ResultAsync<void, GithubCallError> {
  return issueId(github, repo, blocker).andThen((id) =>
    github
      .json(repo, 'DELETE', `/repos/${repo}/issues/${number}/dependencies/blocked_by/${id}`)
      .map(() => undefined),
  );
}

/** Make issue `child` of `repo` a sub-issue of issue `parent`. */
export function addSubIssue(
  github: RepoGithub,
  repo: string,
  parent: number,
  child: number,
): ResultAsync<void, GithubCallError> {
  return issueId(github, repo, child).andThen((id) =>
    github
      .json(repo, 'POST', `/repos/${repo}/issues/${parent}/sub_issues`, { sub_issue_id: id })
      .map(() => undefined),
  );
}

/**
 * Every sub-issue of issue `parent` in `repo`, open or closed; one of unknown
 * state is open. An error when a page cannot be read or there are too many:
 * the caller must not take a part of them for all.
 */
export function subIssuesOf(
  github: RepoGithub,
  repo: string,
  parent: number,
): ResultAsync<Array<{ number: number; state: 'open' | 'closed' }>, GithubCallError> {
  const read = (
    page: number,
    before: RestRelatedIssue[],
  ): ResultAsync<RestRelatedIssue[], GithubCallError> =>
    github
      .json<RestRelatedIssue[]>(
        repo,
        'GET',
        `/repos/${repo}/issues/${parent}/sub_issues?per_page=${PAGE_SIZE}&page=${page}`,
      )
      .andThen((items) => {
        if (!Array.isArray(items)) {
          return errAsync({ message: `GitHub's sub-issues of #${parent} are not a list` });
        }
        const all = [...before, ...items];
        if (items.length < PAGE_SIZE) return okAsync(all);
        return page < MAX_PAGES
          ? read(page + 1, all)
          : errAsync({ message: `#${parent} has more sub-issues than can be read` });
      });
  return read(1, []).map((subs) =>
    subs.map(({ number, state }) => ({ number, state: state === 'closed' ? 'closed' : 'open' })),
  );
}
