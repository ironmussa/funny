/**
 * Uncommitted line stats of each checked-out branch, for the commit graph's
 * branch chips: what is not committed yet in the checkout (the main one or a
 * linked worktree) where the branch is checked out.
 */

import { createConcurrencyLimiter } from '@funny/shared/async';
import { processError, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { getNativeGit } from './native.js';
import { getGitWriteGeneration } from './process.js';
import { scanStatusSummary } from './status.js';
import { uncommittedStatsCache, type UncommittedStats } from './uncommitted-stats-cache.js';
import { isSameCheckoutPath, readWorktreeEntries } from './worktree.js';

/** Working trees read at once by one request. */
const UNCOMMITTED_STATS_CONCURRENCY = 4;

/** What is not committed yet in the checkout where a branch is checked out. */
export interface BranchUncommittedStats extends UncommittedStats {
  branch: string;
  /** The checkout's folder, as `git worktree list` reports it. */
  worktreePath: string;
  /** The checkout the request was made from. */
  isCurrent: boolean;
}

export interface BranchUncommittedStatsOptions {
  /**
   * Serve each checkout's last stats at once and scan it again in the
   * background, calling this with the branch of a checkout whose stats changed.
   * Only for callers that ask again when told; without it every checkout is
   * scanned.
   */
  onChanged?: (branch: string) => void;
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
  options: BranchUncommittedStatsOptions = {},
): ResultAsync<BranchUncommittedStats[], DomainError> {
  return readWorktreeEntries(cwd).andThen((entries) => {
    const limit = createConcurrencyLimiter(UNCOMMITTED_STATS_CONCURRENCY);
    return ResultAsync.fromSafePromise(
      Promise.all(
        checkedOutBranches(entries, branches).map((entry) =>
          limit(async (): Promise<BranchUncommittedStats | null> => {
            const isCurrent = isSameCheckoutPath(entry.path, cwd);
            // The caller's own spelling of its checkout: funny's writes there,
            // which drop the cached stats, name it that way (a symlink).
            const stats = await uncommittedStatsOf(
              isCurrent ? cwd : entry.path,
              entry.branch,
              options,
            );
            if (stats.isErr()) return null;
            const { filesChanged, linesAdded, linesDeleted } = stats.value;
            if (filesChanged === 0 && linesAdded === 0 && linesDeleted === 0) return null;
            return {
              branch: entry.branch,
              worktreePath: entry.path,
              isCurrent,
              filesChanged,
              linesAdded,
              linesDeleted,
            };
          }),
        ),
      ),
    ).map((all) => all.filter((stats): stats is BranchUncommittedStats => stats !== null));
  });
}

function uncommittedStatsOf(
  checkout: string,
  branch: string,
  { onChanged }: BranchUncommittedStatsOptions,
): ResultAsync<UncommittedStats, DomainError> {
  if (!onChanged) return scanUncommittedStats(checkout);
  return new ResultAsync(
    uncommittedStatsCache.get(checkout, {
      lookup: async () => scanUncommittedStats(checkout),
      onChanged: () => onChanged(branch),
      version: getGitWriteGeneration(checkout),
    }),
  );
}

function scanUncommittedStats(checkout: string): ResultAsync<UncommittedStats, DomainError> {
  const native = getNativeGit();
  if (!native?.getUncommittedStats) return statsFromStatus(checkout);
  return ResultAsync.fromPromise(native.getUncommittedStats(checkout), (error) =>
    processError(String(error), 1, ''),
  ).orElse(() => statsFromStatus(checkout));
}

function statsFromStatus(checkout: string): ResultAsync<UncommittedStats, DomainError> {
  return scanStatusSummary(checkout).map(({ dirtyFileCount, linesAdded, linesDeleted }) => ({
    filesChanged: dirtyFileCount,
    linesAdded,
    linesDeleted,
  }));
}
