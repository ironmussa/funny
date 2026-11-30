/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What the description of a lane's finish pull request is built from, read on
 * GitHub as the factory's enabler: the body of each pull request the lane
 * merged (its evidence), the files the finish changes, which commit each pick
 * of the finish branch carries and whether it changed on the way, and the
 * checks of the finish pull request's head. Also the one write: the finish
 * pull request's own body, which the factory completes as its checks and its
 * analysis come in.
 */
import type { GithubCallError, RepoGithub } from '@funny/core/github-app';
import { okAsync, ResultAsync } from 'neverthrow';

/** A file a finish pull request changes. */
export interface LaneChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

/** A commit of the finish branch that carries a lane commit (its `-x` line). */
export interface LanePickPair {
  /** The commit on the finish branch. */
  sha: string;
  /** The lane commit it carries. */
  carries: string;
  title: string;
}

/** One check of a commit, as GitHub's check runs report it. */
export interface LaneCheckRun {
  name: string;
  /** `queued`, `in_progress` or `completed`. */
  status: string;
  /** Set once completed: `success`, `failure`, `skipped`, `neutral`, `cancelled`, `timed_out`… */
  conclusion: string | null;
}

interface RestCompare {
  commits: Array<{ sha: string; commit: { message: string } }>;
  files?: Array<{ filename: string; additions: number; deletions: number }>;
}

const PICK_TRAILER = /\(cherry picked from commit ([0-9a-f]{40})\)/;

/** The most commits and files GitHub's compare lists in one answer. */
const COMPARE_LIMIT = 250;

const encodeBranch = (name: string) => name.split('/').map(encodeURIComponent).join('/');

/**
 * A commit's change as text that does not depend on where it applies: each
 * file's patch without its hunk headers (whose line numbers move when the
 * commit lands on another branch). Two picks of one change compare equal.
 */
export function normalizedPatch(
  files: ReadonlyArray<{ filename: string; patch?: string }>,
): string {
  return [...files]
    .sort((a, b) => a.filename.localeCompare(b.filename))
    .map((file) => {
      const lines = (file.patch ?? '').split('\n').filter((line) => !line.startsWith('@@'));
      return `${file.filename}\n${lines.join('\n')}`;
    })
    .join('\n');
}

export function createFactoryLaneReportReads(repo: string, github: RepoGithub) {
  const compare = (base: string, head: string) =>
    github.json<RestCompare>(
      repo,
      'GET',
      `/repos/${repo}/compare/${encodeBranch(base)}...${encodeBranch(head)}?per_page=${COMPARE_LIMIT}`,
    );

  return {
    /** Pull request `number`'s body and head commit. */
    pullRequest(number: number): ResultAsync<{ body: string; headSha: string }, GithubCallError> {
      return github
        .json<{ body: string | null; head: { sha: string } }>(
          repo,
          'GET',
          `/repos/${repo}/pulls/${number}`,
        )
        .map((pull) => ({ body: pull.body ?? '', headSha: pull.head.sha }));
    },

    /** Replace pull request `number`'s body. */
    setPullRequestBody(number: number, body: string): ResultAsync<void, GithubCallError> {
      return github
        .json(repo, 'PATCH', `/repos/${repo}/pulls/${number}`, { body })
        .map(() => undefined);
    },

    /** The files `head` changes over `base` (GitHub lists at most 300). */
    changedFiles(base: string, head: string): ResultAsync<LaneChangedFile[], GithubCallError> {
      return compare(base, head).map((answer) =>
        (answer.files ?? []).map((file) => ({
          path: file.filename,
          additions: file.additions,
          deletions: file.deletions,
        })),
      );
    },

    /** The commits of `head` over `base` that carry a lane commit, oldest first. */
    pickPairs(base: string, head: string): ResultAsync<LanePickPair[], GithubCallError> {
      return compare(base, head).map((answer) =>
        answer.commits.flatMap((commit) => {
          const carried = PICK_TRAILER.exec(commit.commit.message)?.[1];
          if (!carried) return [];
          return [
            {
              sha: commit.sha,
              carries: carried,
              title: commit.commit.message.split('\n')[0] ?? '',
            },
          ];
        }),
      );
    },

    /** Commit `sha`'s change, comparable across branches (`normalizedPatch`). */
    commitPatch(sha: string): ResultAsync<string, GithubCallError> {
      return github
        .json<{
          files?: Array<{ filename: string; patch?: string }>;
        }>(repo, 'GET', `/repos/${repo}/commits/${sha}`)
        .map((commit) => normalizedPatch(commit.files ?? []));
    },

    /** The check runs of commit `sha` (the first hundred). */
    checkRuns(sha: string): ResultAsync<LaneCheckRun[], GithubCallError> {
      return github
        .json<{
          check_runs: Array<{ name: string; status: string; conclusion: string | null }>;
        }>(repo, 'GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100`)
        .map((answer) =>
          answer.check_runs.map((run) => ({
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
          })),
        )
        .orElse(() => okAsync<LaneCheckRun[], GithubCallError>([]));
    },
  };
}

export type FactoryLaneReportReads = ReturnType<typeof createFactoryLaneReportReads>;
