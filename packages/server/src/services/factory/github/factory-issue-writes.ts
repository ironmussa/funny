/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The issue reads and writes an agent's issue tools use on GitHub (openspec
 * project-orchestrator-tools): a page of the repository's issues, several
 * labels at once, reopening, and the "blocked by" relation. The caller
 * supplies the REST client and therefore the token.
 */

import {
  addIssueBlocker,
  removeIssueBlocker,
  type GithubCallError,
  type RepoGithub,
} from '@funny/core/github-app';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { isString } from '../../../lib/value-guards.js';
import type { IssueAuthorRole, IssueListPage, IssueListQuery } from '../host/index.js';

/** Label names from GitHub's issue payload, which lists labels as objects or strings. */
export function labelNames(labels: Array<string | { name?: string }> | undefined): string[] {
  return (labels ?? [])
    .map((l) => (isString(l) ? l : (l.name ?? '')))
    .filter((name) => name.length > 0);
}

/** GitHub's `author_association` as the port's author role: owner, member and collaborator write. */
export function authorRoleOf(association: string | null | undefined): IssueAuthorRole {
  if (!association) return 'unknown';
  return association === 'OWNER' || association === 'MEMBER' || association === 'COLLABORATOR'
    ? 'writer'
    : 'other';
}

/** The most issues one listing page carries (GitHub's own page cap). */
const LIST_PAGE_MAX = 100;

interface RawListedIssue {
  number: number;
  title: string;
  html_url: string;
  state?: string;
  pull_request?: unknown;
  updated_at?: string;
  labels?: Array<string | { name?: string }>;
  assignees?: Array<{ login?: string }> | null;
}

/** One page of `repo`'s issues; the cursor is GitHub's page number. */
function listIssuesPage(
  github: RepoGithub,
  repo: string,
  query: IssueListQuery,
): ResultAsync<IssueListPage, GithubCallError> {
  const page = Math.max(1, Number.parseInt(query.cursor ?? '1', 10) || 1);
  const perPage = Math.min(Math.max(1, query.limit), LIST_PAGE_MAX);
  const params = new URLSearchParams({
    state: query.state,
    sort: 'updated',
    direction: 'desc',
    per_page: String(perPage),
    page: String(page),
  });
  if (query.labels && query.labels.length > 0) params.set('labels', query.labels.join(','));
  return github
    .json<RawListedIssue[]>(repo, 'GET', `/repos/${repo}/issues?${params.toString()}`)
    .map((raw) => ({
      // GitHub's issues endpoint also answers pull requests; they carry `pull_request`.
      // A page they shrank still counts as full for the cursor.
      issues: raw
        .filter((i) => !i.pull_request)
        .map((i) => ({
          number: i.number,
          title: i.title,
          url: i.html_url,
          state: i.state === 'closed' ? ('closed' as const) : ('open' as const),
          labels: labelNames(i.labels),
          assignees: (i.assignees ?? []).map((a) => a.login ?? '').filter((l) => l.length > 0),
          updatedAt: i.updated_at ?? '',
        })),
      nextCursor: raw.length < perPage ? null : String(page + 1),
    }));
}

export function createFactoryIssueWrites(repo: string, github: RepoGithub) {
  return {
    /** One page of the repository's issues, newest update first. */
    listIssues(query: IssueListQuery): ResultAsync<IssueListPage, GithubCallError> {
      return listIssuesPage(github, repo, query);
    },

    /** Put `add` on the issue and take `remove` off it; a missing label is fine. */
    editLabels(
      issueNumber: number,
      labels: { add: string[]; remove: string[] },
    ): ResultAsync<void, GithubCallError> {
      const issuePath = `/repos/${repo}/issues/${issueNumber}/labels`;
      const removeOne = (name: string): ResultAsync<void, GithubCallError> =>
        github
          .json(repo, 'DELETE', `${issuePath}/${encodeURIComponent(name)}`)
          .map(() => undefined)
          .orElse((error) => (error.status === 404 ? okAsync(undefined) : errAsync(error)));
      const removed = labels.remove.reduce<ResultAsync<void, GithubCallError>>(
        (chain, name) => chain.andThen(() => removeOne(name)),
        okAsync(undefined),
      );
      return removed.andThen(() =>
        labels.add.length > 0
          ? github.json(repo, 'POST', issuePath, { labels: labels.add }).map(() => undefined)
          : okAsync(undefined),
      );
    },

    /** Reopen a closed issue. */
    reopenIssue(issueNumber: number): ResultAsync<void, GithubCallError> {
      return github
        .json(repo, 'PATCH', `/repos/${repo}/issues/${issueNumber}`, { state: 'open' })
        .map(() => undefined);
    },

    /** Issue `blocker` blocks `issueNumber` from now on. */
    addBlocker(issueNumber: number, blocker: number): ResultAsync<void, GithubCallError> {
      return addIssueBlocker(github, repo, issueNumber, blocker);
    },

    /** Issue `blocker` no longer blocks `issueNumber`. */
    removeBlocker(issueNumber: number, blocker: number): ResultAsync<void, GithubCallError> {
      return removeIssueBlocker(github, repo, issueNumber, blocker);
    },
  };
}
