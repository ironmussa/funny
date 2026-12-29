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
  addSubIssue,
  canWriteToRepo,
  removeIssueBlocker,
  subIssuesOf,
  type GithubCallError,
  type RepoGithub,
} from '@funny/core/github-app';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { isString } from '../../../lib/value-guards.js';
import type {
  IssueAuthorRole,
  IssueListPage,
  IssueListQuery,
  MarkedIssue,
  SubIssue,
} from '../host/index.js';

/** Label names from GitHub's issue payload, which lists labels as objects or strings. */
export function labelNames(labels: Array<string | { name?: string }> | undefined): string[] {
  return (labels ?? [])
    .map((l) => (isString(l) ? l : (l.name ?? '')))
    .filter((name) => name.length > 0);
}

/** Who wrote a text, as GitHub's issue payload says it. */
export interface RawAuthor {
  user?: { login?: string } | null;
  author_association?: string | null;
}

/**
 * The role of each author on `repo`. GitHub's `author_association` settles who
 * certainly writes (the owner) and who certainly does not; a member of the
 * organization or a collaborator may only read, so their permission is asked,
 * once each. One that cannot be read is `unknown`, which counts as no writer.
 */
export function authorRoles(
  github: RepoGithub,
  repo: string,
  authors: readonly RawAuthor[],
): ResultAsync<(author: RawAuthor) => IssueAuthorRole, never> {
  const mayOnlyRead = ({ author_association: association }: RawAuthor) =>
    association === 'MEMBER' || association === 'COLLABORATOR';
  const logins = new Set(authors.filter(mayOnlyRead).flatMap(({ user }) => user?.login ?? []));
  const asked = [...logins].map((login) =>
    canWriteToRepo(github, repo, login)
      .map((writes): [string, IssueAuthorRole] => [login, writes ? 'writer' : 'other'])
      .orElse(() => okAsync<[string, IssueAuthorRole], never>([login, 'unknown'])),
  );
  return ResultAsync.combine(asked).map((answers) => {
    const roles = new Map(answers);
    return (author) => {
      if (!author.author_association) return 'unknown';
      if (author.author_association === 'OWNER') return 'writer';
      if (!mayOnlyRead(author)) return 'other';
      return roles.get(author.user?.login ?? '') ?? 'unknown';
    };
  });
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

interface RawTextIssue {
  number: number;
  html_url: string;
  created_at: string;
  body?: string | null;
  user?: { login?: string } | null;
  pull_request?: unknown;
}

/** Longer searches are cut: the marker is looked for from minutes before it was written. */
const MARKED_PAGES_MAX = 10;

/** The issues an App opened since `since` whose body carries `marker`, newest first. */
function findMarkedIssues(
  github: RepoGithub,
  repo: string,
  marker: string,
  since: string,
): ResultAsync<MarkedIssue[], GithubCallError> {
  const from = Date.parse(since);
  const read = (page: number): ResultAsync<MarkedIssue[], GithubCallError> => {
    const params = new URLSearchParams({
      state: 'all',
      sort: 'created',
      direction: 'desc',
      since,
      per_page: String(LIST_PAGE_MAX),
      page: String(page),
    });
    return github
      .json<RawTextIssue[]>(repo, 'GET', `/repos/${repo}/issues?${params.toString()}`)
      .andThen((raw) => {
        const recent = raw.filter((issue) => Date.parse(issue.created_at) >= from);
        const found = recent.flatMap(({ number, html_url: url, body, user, pull_request: pull }) =>
          // Anyone can copy a marker; no person can post as an App.
          !pull && body?.includes(marker) && user?.login?.endsWith('[bot]')
            ? [{ number, url, body }]
            : [],
        );
        // GitHub's `since` is by update, this one by creation: an older issue ends the search.
        const last = recent.length < LIST_PAGE_MAX || page >= MARKED_PAGES_MAX;
        return last ? okAsync(found) : read(page + 1).map((older) => [...found, ...older]);
      });
  };
  return read(1);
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

    /** The issues an App opened since `since` whose body carries `marker`. */
    markedIssues(marker: string, since: string): ResultAsync<MarkedIssue[], GithubCallError> {
      return findMarkedIssues(github, repo, marker, since);
    },

    /** Issue `child` is a sub-issue of `parent` from now on. */
    addSubIssue(parent: number, child: number): ResultAsync<void, GithubCallError> {
      return addSubIssue(github, repo, parent, child);
    },

    /** Every sub-issue of `parent`, or an error when they could not all be read. */
    subIssues(parent: number): ResultAsync<SubIssue[], GithubCallError> {
      return subIssuesOf(github, repo, parent);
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
