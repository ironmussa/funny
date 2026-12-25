/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The repository's folders at one commit, and a new file offered as a pull
 * request (openspec repo-automations, D8 and D12). Part of
 * `createFactoryRepoReads`.
 */
import { IMMUTABLE_READ } from '@funny/core/github-api';
import type { GithubCallError, RepoGithub } from '@funny/core/github-app';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { ProposedFile, RepoEntry } from '../host/index.js';

interface RawEntry {
  name: string;
  type: string;
  sha: string;
  size?: number;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

const toEntry = ({ name, type, sha, size }: RawEntry): RepoEntry => ({
  name,
  type: type === 'file' || type === 'dir' || type === 'symlink' ? type : 'other',
  oid: sha,
  size: size ?? 0,
});

export function createRepoFiles(repo: string, github: RepoGithub) {
  /** Commit `file` to `branch`, which was just made, and open its pull request into `base`. */
  const offer = (
    file: ProposedFile,
    base: string,
  ): ResultAsync<{ number: number; url: string }, GithubCallError> =>
    github
      // Without a `sha`, GitHub refuses a path that exists.
      .json(repo, 'PUT', `/repos/${repo}/contents/${encodePath(file.path)}`, {
        message: file.title,
        content: Buffer.from(file.content, 'utf8').toString('base64'),
        branch: file.branch,
      })
      .andThen(() =>
        github.json<{ number: number; html_url: string }>(repo, 'POST', `/repos/${repo}/pulls`, {
          head: file.branch,
          base,
          title: file.title,
          body: file.body,
        }),
      )
      .map((pull) => ({ number: pull.number, url: pull.html_url }));

  return {
    /** The entries of folder `path` as of commit `sha`, or null when it is absent (or a file). */
    listFolderAt(path: string, sha: string): ResultAsync<RepoEntry[] | null, GithubCallError> {
      return github
        .json<RawEntry[] | RawEntry>(
          repo,
          'GET',
          `/repos/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(sha)}`,
          undefined,
          IMMUTABLE_READ,
        )
        .map((entries) => (Array.isArray(entries) ? entries.map(toEntry) : null))
        .orElse((error) =>
          error.status === 404
            ? okAsync<RepoEntry[] | null, GithubCallError>(null)
            : errAsync<RepoEntry[] | null, GithubCallError>(error),
        );
    },

    /** Offer a new file from a branch cut from the repository's DEFAULT branch. */
    proposeFile(file: ProposedFile): ResultAsync<{ number: number; url: string }, GithubCallError> {
      const dropBranch = () =>
        github.json(repo, 'DELETE', `/repos/${repo}/git/refs/heads/${encodePath(file.branch)}`);
      return github
        .json<{ default_branch: string }>(repo, 'GET', `/repos/${repo}`)
        .andThen(({ default_branch: base }) =>
          github
            .json<{ sha: string }>(repo, 'GET', `/repos/${repo}/commits/${encodePath(base)}`)
            .andThen(({ sha }) =>
              github.json(repo, 'POST', `/repos/${repo}/git/refs`, {
                ref: `refs/heads/${file.branch}`,
                sha,
              }),
            )
            .andThen(() =>
              offer(file, base).orElse((error) =>
                // Nothing is left behind; the failure told is the first one.
                dropBranch()
                  .map(() => undefined)
                  .orElse(() => okAsync<undefined, GithubCallError>(undefined))
                  .andThen(() => errAsync<{ number: number; url: string }, GithubCallError>(error)),
              ),
            ),
        );
    },
  };
}
