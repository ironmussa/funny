/**
 * Line stats of the commits a local branch has not pushed yet, for the commit
 * graph's branch chips.
 */

import { processError, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { getDefaultBranch } from './branch.js';
import { listBranchRefs } from './log.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';

/** Most branches one request may ask about: each one costs a `git diff`. */
export const MAX_PENDING_STATS_BRANCHES = 50;

/** What a branch's unpushed commits change, against the commit they start from. */
export interface BranchPendingStats {
  branch: string;
  /** The ref the stats are measured from (`origin/<branch>`, or the default branch). */
  base: string;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/** The counts `git diff --shortstat` prints. */
export type ShortstatCounts = Pick<
  BranchPendingStats,
  'filesChanged' | 'linesAdded' | 'linesDeleted'
>;

/** Parse `git diff --shortstat` (` 3 files changed, 10 insertions(+), 2 deletions(-)`). */
export function parseShortstat(stdout: string): ShortstatCounts {
  const number = (pattern: RegExp) => Number(stdout.match(pattern)?.[1] ?? 0);
  return {
    filesChanged: number(/(\d+) files? changed/),
    linesAdded: number(/(\d+) insertions?\(\+\)/),
    linesDeleted: number(/(\d+) deletions?\(-\)/),
  };
}

/**
 * The ref a branch's pending commits are measured from: its own branch on
 * origin when it has one (the commits not pushed), else the default branch
 * (on origin, or local) — what a pull request of the branch would show.
 */
export function pendingStatsBase(
  branch: string,
  refs: ReadonlySet<string>,
  defaultBranch: string | null,
): string | null {
  if (refs.has(`refs/remotes/origin/${branch}`)) return `refs/remotes/origin/${branch}`;
  if (!defaultBranch || defaultBranch === branch) return null;
  if (refs.has(`refs/remotes/origin/${defaultBranch}`)) {
    return `refs/remotes/origin/${defaultBranch}`;
  }
  if (refs.has(`refs/heads/${defaultBranch}`)) return `refs/heads/${defaultBranch}`;
  return null;
}

function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, '');
}

/**
 * For each named local branch, the line stats of `base...branch` (from their
 * merge base to the branch). A branch that does not exist, has no base, or
 * whose diff is empty is left out.
 */
export function getBranchPendingStats(
  cwd: string,
  branches: readonly string[],
): ResultAsync<BranchPendingStats[], DomainError> {
  const wanted = [...new Set(branches)]
    .filter((branch) => isSafeGitRefArg(branch))
    .slice(0, MAX_PENDING_STATS_BRANCHES);
  if (wanted.length === 0) return ResultAsync.fromSafePromise(Promise.resolve([]));

  return ResultAsync.combine([listBranchRefs(cwd), getDefaultBranch(cwd)]).andThen(
    ([tips, defaultBranch]) => {
      const refs = new Set(tips.map((tip) => tip.ref));
      return ResultAsync.fromPromise(
        Promise.all(
          wanted.map(async (branch): Promise<BranchPendingStats | null> => {
            const head = `refs/heads/${branch}`;
            const base = pendingStatsBase(branch, refs, defaultBranch);
            if (!refs.has(head) || !base) return null;
            const result = await gitRead(['diff', '--shortstat', `${base}...${head}`, '--'], {
              cwd,
              reject: false,
            });
            if (result.exitCode !== 0) return null;
            const stats = parseShortstat(result.stdout);
            if (stats.filesChanged === 0) return null;
            return { branch, base: shortRef(base), ...stats };
          }),
        ),
        (error) => processError(String(error)),
      ).map((all) => all.filter((stats): stats is BranchPendingStats => stats !== null));
    },
  );
}
