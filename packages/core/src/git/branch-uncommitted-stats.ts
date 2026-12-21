/**
 * Uncommitted line stats of each checked-out branch, for the commit graph's
 * branch chips: what is not committed yet in the checkout (the main one or a
 * linked worktree) where the branch is checked out.
 */

import { createConcurrencyLimiter } from '@funny/shared/async';
import { processError, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { getNativeGit } from './native.js';
import { getStatusSummary } from './status.js';
import { isSameCheckoutPath, readWorktreeEntries } from './worktree.js';

/** Working trees read at once by one request. */
const UNCOMMITTED_STATS_CONCURRENCY = 4;

/** What is not committed yet in the checkout where a branch is checked out. */
export interface BranchUncommittedStats {
  branch: string;
  /** The checkout's folder, as `git worktree list` reports it. */
  worktreePath: string;
  /** The checkout the request was made from. */
  isCurrent: boolean;
  /** Tracked dirty files plus untracked files, as the graph's WIP row counts them. */
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/**
 * The checked-out branches of `entries`, each once (a branch is checked out in
 * one worktree at most; detached and bare entries have none), limited to
 * `branches` when given.
 */
export function checkedOutBranches(
  entries: readonly { path: string; branch?: string }[],
  branches?: readonly string[],
): { path: string; branch: string }[] {
  const wanted = branches && branches.length > 0 ? new Set(branches) : null;
  const seen = new Set<string>();
  const out: { path: string; branch: string }[] = [];
  for (const { path, branch } of entries) {
    if (!branch || seen.has(branch)) continue;
    if (wanted && !wanted.has(branch)) continue;
    seen.add(branch);
    out.push({ path, branch });
  }
  return out;
}

/**
 * Resolves the worktree path where `branch` is currently checked out (main
 * checkout or linked worktree), from `git worktree list`. Returns `null` when
 * the branch is not checked out in any worktree.
 */
export function resolveBranchWorktreePath(
  cwd: string,
  branch: string,
): ResultAsync<string | null, DomainError> {
  return readWorktreeEntries(cwd).map(
    (entries) => checkedOutBranches(entries, [branch])[0]?.path ?? null,
  );
}

/**
 * For each branch checked out in a worktree of the repository at `cwd` (the
 * worktrees come from git, never from the caller), the uncommitted stats of
 * that worktree, computed like the graph's WIP row (`getStatusSummary`:
 * staged and unstaged changes against HEAD, untracked files counted by their
 * lines). A clean checkout, or one that cannot be read, is left out.
 */
export function getBranchUncommittedStats(
  cwd: string,
  branches?: readonly string[],
): ResultAsync<BranchUncommittedStats[], DomainError> {
  const native = getNativeGit();
  if (native?.getBranchUncommittedStats) {
    return ResultAsync.fromPromise(
      native.getBranchUncommittedStats(cwd, branches ? [...branches] : null),
      (error) => processError(String(error), 1, ''),
    ).orElse(() => getBranchUncommittedStatsFallback(cwd, branches));
  }
  return getBranchUncommittedStatsFallback(cwd, branches);
}

function getBranchUncommittedStatsFallback(
  cwd: string,
  branches?: readonly string[],
): ResultAsync<BranchUncommittedStats[], DomainError> {
  return readWorktreeEntries(cwd).andThen((entries) => {
    const limit = createConcurrencyLimiter(UNCOMMITTED_STATS_CONCURRENCY);
    return ResultAsync.fromSafePromise(
      Promise.all(
        checkedOutBranches(entries, branches).map((entry) =>
          limit(async (): Promise<BranchUncommittedStats | null> => {
            const summary = await getStatusSummary(entry.path);
            if (summary.isErr()) return null;
            const { dirtyFileCount, linesAdded, linesDeleted } = summary.value;
            if (dirtyFileCount === 0 && linesAdded === 0 && linesDeleted === 0) return null;
            return {
              branch: entry.branch,
              worktreePath: entry.path,
              isCurrent: isSameCheckoutPath(entry.path, cwd),
              filesChanged: dirtyFileCount,
              linesAdded,
              linesDeleted,
            };
          }),
        ),
      ),
    ).map((all) => all.filter((stats): stats is BranchUncommittedStats => stats !== null));
  });
}
