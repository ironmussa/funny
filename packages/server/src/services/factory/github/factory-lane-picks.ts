/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Carrying a lane's own commits onto another branch on GitHub (openspec
 * factory-lanes, D8): when the branch a lane finishes into does not contain
 * the branch it started from, a pull request from the lane itself would carry
 * every commit of that base the finish branch lacks. "Finish lane" then puts
 * only the lane's own commits on a branch cut from the finish branch.
 *
 * GitHub has no cherry-pick endpoint. Each pick is a three-way merge done with
 * the merges endpoint: the branch is moved to a commit with its own tree and
 * the picked commit's parent, the picked commit is merged into it (merge base:
 * that parent, so the result is the branch plus the commit's change), and the
 * result's tree becomes a one-parent commit on the branch's head. Only a
 * branch the factory owns is moved this way.
 */
import type { GithubCallError, RepoGithub } from '@funny/core/github-app';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

/** One commit of a lane that is not a merge: what the lane itself changed. */
export interface LaneOwnCommit {
  sha: string;
  /** The first line of its message. */
  title: string;
}

// A type alias, not an interface: a request body must be an index-signature JSON object.
type RestCommitAuthor = {
  name: string;
  email: string;
  date: string;
};

interface RestCompareCommit {
  sha: string;
  parents: Array<{ sha: string }>;
  commit: { message: string };
}

interface RestGitCommit {
  sha: string;
  tree: { sha: string };
  message: string;
  author: RestCommitAuthor;
  parents: Array<{ sha: string }>;
}

/** The line `git cherry-pick -x` adds, which says which commit a pick carries. */
const PICK_TRAILER = /\(cherry picked from commit ([0-9a-f]{40})\)/g;

/** `message` with the `git cherry-pick -x` line for `sha`, as a person's pick would have it. */
const withPickTrailer = (message: string, sha: string): string =>
  `${message.trimEnd()}\n\n(cherry picked from commit ${sha})\n`;

/** The most commits GitHub's compare lists in one answer. */
const COMPARE_LIMIT = 250;

const encodeBranch = (name: string) => name.split('/').map(encodeURIComponent).join('/');

export function createFactoryLanePicks(repo: string, github: RepoGithub) {
  const gitCommit = (sha: string) =>
    github.json<RestGitCommit>(repo, 'GET', `/repos/${repo}/git/commits/${sha}`);

  const moveBranch = (branch: string, sha: string) =>
    github
      .json(repo, 'PATCH', `/repos/${repo}/git/refs/heads/${encodeBranch(branch)}`, {
        sha,
        force: true,
      })
      .map(() => undefined);

  const makeCommit = (input: {
    message: string;
    tree: string;
    parents: string[];
    author?: RestCommitAuthor;
  }) => github.json<{ sha: string }>(repo, 'POST', `/repos/${repo}/git/commits`, input);

  return {
    /**
     * The commits `head` has and `base` does not, oldest first, without merge
     * commits (a sync's merge of the base, a run's merge of its branch: their
     * own commits are listed on their own). Refused past what one compare lists.
     */
    ownCommits(base: string, head: string): ResultAsync<LaneOwnCommit[], GithubCallError> {
      return github
        .json<{ total_commits: number; commits: RestCompareCommit[] }>(
          repo,
          'GET',
          `/repos/${repo}/compare/${encodeBranch(base)}...${encodeBranch(head)}?per_page=${COMPARE_LIMIT}`,
        )
        .andThen((compare) =>
          compare.total_commits > compare.commits.length
            ? errAsync<LaneOwnCommit[], GithubCallError>({
                message: `${head} has ${compare.total_commits} commits that ${base} has not; at most ${COMPARE_LIMIT} can be carried`,
              })
            : okAsync<LaneOwnCommit[], GithubCallError>(
                compare.commits
                  .filter((commit) => commit.parents.length === 1)
                  .map((commit) => ({
                    sha: commit.sha,
                    title: commit.commit.message.split('\n')[0] ?? '',
                  })),
              ),
        );
    },

    /**
     * The commits whose picks `head` carries over `base`: the shas named by the
     * `(cherry picked from commit …)` lines of its own commits, whether the
     * factory, its agent or a person picked them.
     */
    pickedCommits(base: string, head: string): ResultAsync<Set<string>, GithubCallError> {
      return github
        .json<{ commits: RestCompareCommit[] }>(
          repo,
          'GET',
          `/repos/${repo}/compare/${encodeBranch(base)}...${encodeBranch(head)}?per_page=${COMPARE_LIMIT}`,
        )
        .map(
          (compare) =>
            new Set(
              compare.commits.flatMap((commit) =>
                [...commit.commit.message.matchAll(PICK_TRAILER)].map((match) => match[1]!),
              ),
            ),
        );
    },

    /**
     * Apply commit `sha`'s change on top of `branch` (a branch the factory
     * owns): `picked`, `empty` when the branch has that change already (no
     * commit is made), or `conflict`. On `empty` and `conflict` the branch is
     * put back where it was.
     */
    cherryPick(
      branch: string,
      sha: string,
    ): ResultAsync<'picked' | 'empty' | 'conflict', GithubCallError> {
      type Outcome = 'picked' | 'empty' | 'conflict';
      const ref = `/repos/${repo}/git/ref/heads/${encodeBranch(branch)}`;
      return github.json<{ object: { sha: string } }>(repo, 'GET', ref).andThen((head) =>
        ResultAsync.combine([gitCommit(head.object.sha), gitCommit(sha)] as const).andThen(
          ([onto, picked]) => {
            const parent = picked.parents[0]?.sha;
            if (!parent) {
              return errAsync<Outcome, GithubCallError>({
                message: `${sha} has no parent to pick it from`,
              });
            }
            const restore = () => moveBranch(branch, onto.sha);
            return makeCommit({
              message: `Pick ${sha.slice(0, 9)}`,
              tree: onto.tree.sha,
              parents: [parent],
            })
              .andThen((scratch) => moveBranch(branch, scratch.sha))
              .andThen(() =>
                github
                  .json<{ commit?: { tree?: { sha?: string } } } | undefined>(
                    repo,
                    'POST',
                    `/repos/${repo}/merges`,
                    { base: branch, head: sha, commit_message: `Pick ${sha.slice(0, 9)}` },
                  )
                  .map((merged) => merged?.commit?.tree?.sha ?? null)
                  .orElse((error) =>
                    error.status === 409
                      ? okAsync<string | null | 'conflict', GithubCallError>('conflict')
                      : errAsync<string | null | 'conflict', GithubCallError>(error),
                  ),
              )
              .andThen((tree): ResultAsync<Outcome, GithubCallError> => {
                if (tree === 'conflict') return restore().map(() => 'conflict' as const);
                if (tree === null || tree === onto.tree.sha) {
                  return restore().map(() => 'empty' as const);
                }
                return makeCommit({
                  message: withPickTrailer(picked.message, sha),
                  tree,
                  parents: [onto.sha],
                  author: picked.author,
                })
                  .andThen((made) => moveBranch(branch, made.sha))
                  .map(() => 'picked' as const);
              });
          },
        ),
      );
    },
  };
}

export type FactoryLanePicks = ReturnType<typeof createFactoryLanePicks>;
