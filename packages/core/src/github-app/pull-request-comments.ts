/**
 * What people and bots wrote on a pull request, and the factory's replies
 * (openspec factory-pr-comments): its reviews, its inline review comments and
 * its conversation comments, as one list; whether a login may write to the
 * repository; and a reply in a comment's own thread or in the conversation.
 * Called with a repository-scoped token through `RepoGithub`.
 */

import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { GithubCallError, RepoGithub } from './repo-github.js';

/** The three places GitHub keeps what is written on a pull request. */
export type PullRequestCommentKind = 'review' | 'review_comment' | 'issue_comment';

/** One thing written on a pull request, whichever list it came from. */
export interface PullRequestComment {
  kind: PullRequestCommentKind;
  /** GitHub's id, unique within its kind. */
  id: number;
  author: string;
  /** GitHub's account type: `User`, `Bot`, `Organization`. */
  authorType: string;
  body: string;
  /** ISO time it was written (a review's `submitted_at`). */
  createdAt: string;
  url: string;
  /** A review's state (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, …); null for the others. */
  reviewState: string | null;
  /** An inline comment's file and line; null for the others. */
  path: string | null;
  line: number | null;
  /** The inline comment this one answers, when it is a reply in a thread. */
  inReplyTo: number | null;
}

interface GithubUser {
  login?: string;
  type?: string;
}

interface ReviewRow {
  id: number;
  user: GithubUser | null;
  body: string | null;
  state: string;
  submitted_at?: string | null;
  html_url: string;
}

interface ReviewCommentRow {
  id: number;
  user: GithubUser | null;
  body: string | null;
  created_at: string;
  html_url: string;
  path?: string | null;
  line?: number | null;
  original_line?: number | null;
  in_reply_to_id?: number | null;
}

interface IssueCommentRow {
  id: number;
  user: GithubUser | null;
  body: string | null;
  created_at: string;
  html_url: string;
}

/** Pages of 100 read per list; a pull request with more is read up to this many. */
const MAX_PAGES = 5;

function listAll<T>(
  github: RepoGithub,
  repo: string,
  path: string,
): ResultAsync<T[], GithubCallError> {
  const page = (n: number, acc: T[]): ResultAsync<T[], GithubCallError> =>
    github
      .json<T[]>(repo, 'GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${n}`)
      .andThen((rows) => {
        const all = [...acc, ...(rows ?? [])];
        return (rows?.length ?? 0) < 100 || n >= MAX_PAGES ? okAsync(all) : page(n + 1, all);
      });
  return page(1, []);
}

const author = (user: GithubUser | null) => ({
  author: user?.login ?? '',
  authorType: user?.type ?? 'User',
});

/** Every review, inline comment and conversation comment of pull request `number`, oldest first. */
export function listPullRequestComments(
  github: RepoGithub,
  repo: string,
  number: number,
): ResultAsync<PullRequestComment[], GithubCallError> {
  const reviews = listAll<ReviewRow>(github, repo, `/repos/${repo}/pulls/${number}/reviews`).map(
    (rows) =>
      rows.flatMap((row): PullRequestComment[] =>
        // A pending review is the reviewer's draft: it is not on the pull request yet.
        row.state === 'PENDING' || !row.submitted_at
          ? []
          : [
              {
                kind: 'review',
                id: row.id,
                ...author(row.user),
                body: row.body ?? '',
                createdAt: row.submitted_at,
                url: row.html_url,
                reviewState: row.state,
                path: null,
                line: null,
                inReplyTo: null,
              },
            ],
      ),
  );
  const inline = listAll<ReviewCommentRow>(
    github,
    repo,
    `/repos/${repo}/pulls/${number}/comments`,
  ).map((rows) =>
    rows.map((row): PullRequestComment => ({
      kind: 'review_comment',
      id: row.id,
      ...author(row.user),
      body: row.body ?? '',
      createdAt: row.created_at,
      url: row.html_url,
      reviewState: null,
      path: row.path ?? null,
      line: row.line ?? row.original_line ?? null,
      inReplyTo: row.in_reply_to_id ?? null,
    })),
  );
  // GitHub keeps a pull request's conversation in the issues API.
  const conversation = listAll<IssueCommentRow>(
    github,
    repo,
    `/repos/${repo}/issues/${number}/comments`,
  ).map((rows) =>
    rows.map((row): PullRequestComment => ({
      kind: 'issue_comment',
      id: row.id,
      ...author(row.user),
      body: row.body ?? '',
      createdAt: row.created_at,
      url: row.html_url,
      reviewState: null,
      path: null,
      line: null,
      inReplyTo: null,
    })),
  );
  return ResultAsync.combine([reviews, inline, conversation]).map((lists) =>
    lists.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  );
}

/** Whether `login` may write to `repo` (admin, maintain or write); false for read, triage or none. */
export function canWriteToRepo(
  github: RepoGithub,
  repo: string,
  login: string,
): ResultAsync<boolean, GithubCallError> {
  return github
    .json<{ permission?: string; role_name?: string }>(
      repo,
      'GET',
      `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
    )
    .map((answer) => {
      const levels = [answer?.permission, answer?.role_name];
      return levels.some((level) => level === 'admin' || level === 'maintain' || level === 'write');
    })
    .orElse((error) =>
      // GitHub answers 404 for a login that is no collaborator: it may not write.
      error.status === 404 ? okAsync(false) : errAsync(error),
    );
}

/** Reply in the thread of inline review comment `commentId`. */
export function replyToReviewComment(
  github: RepoGithub,
  repo: string,
  number: number,
  commentId: number,
  body: string,
): ResultAsync<void, GithubCallError> {
  return github
    .json(repo, 'POST', `/repos/${repo}/pulls/${number}/comments/${commentId}/replies`, { body })
    .map(() => undefined);
}

/** A comment in the pull request's conversation. */
export function commentOnPullRequest(
  github: RepoGithub,
  repo: string,
  number: number,
  body: string,
): ResultAsync<void, GithubCallError> {
  return github
    .json(repo, 'POST', `/repos/${repo}/issues/${number}/comments`, { body })
    .map(() => undefined);
}
