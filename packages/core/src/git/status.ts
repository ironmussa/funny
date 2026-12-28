/**
 * Git status of a folder and of a branch, and the sync state derived from them.
 */

import type { GitLineCounts, GitSyncState } from '@funny/shared';
import { badRequest, processError, type DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import { getCurrentBranch } from './branch.js';
import { getCheckoutScan, tellOnce } from './checkout-state.js';
import { reuseCommittedSummaries } from './committed-summary-cache.js';
import { getNativeGit } from './native.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';
import type { WorkingTreeScan } from './working-tree.js';

// ─── Types ──────────────────────────────────────────────

export interface GitStatusSummary {
  dirtyFileCount: number;
  unpushedCommitCount: number;
  unpulledCommitCount: number;
  hasRemoteBranch: boolean;
  isMergedIntoBase: boolean;
  /** The uncommitted lines of a scanned folder; the committed ones of a branch that is in none. */
  linesAdded: number;
  linesDeleted: number;
  /** What is not committed in the folder. Absent when no folder was read. */
  uncommitted?: GitLineCounts;
  /** The branch's committed lines against its base. Absent without a base. */
  againstBase?: GitLineCounts;
}

// ─── CLI fallback helpers ───────────────────────────────

type GitResult = Awaited<ReturnType<typeof gitRead>>;

/** Trimmed stdout of a successful command, or '' (failed / missing / empty). */
function okStdout(result: GitResult | null): string {
  return result && result.exitCode === 0 ? result.stdout.trim() : '';
}

/** Parse a `rev-list --count` result; 0 on failure or non-numeric output. */
function parseCount(result: GitResult | null): number {
  return result && result.exitCode === 0 ? parseInt(result.stdout.trim(), 10) || 0 : 0;
}

/** Lines added and deleted by a diff. */
interface LineTotals {
  added: number;
  deleted: number;
}

/** Sum `git diff --numstat` output; binary entries ("-") are skipped. */
function sumNumstat(stdout: string): LineTotals {
  let added = 0;
  let deleted = 0;
  if (!stdout) return { added, deleted };
  for (const line of stdout.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const a = parseInt(parts[0], 10);
    const d = parseInt(parts[1], 10);
    if (!isNaN(a)) added += a;
    if (!isNaN(d)) deleted += d;
  }
  return { added, deleted };
}

// ─── Public API ─────────────────────────────────────────

export interface StatusSummaryOptions {
  /**
   * Called when the folder was scanned again and its uncommitted changes are
   * not the ones of this answer (an older scan is answered at once while a new
   * one runs).
   */
  onChanged?: () => void;
  /** Wait for a scan started now; other readers keep getting the last one until it ends. */
  fresh?: boolean;
}

/** What a branch is with nothing to compare it with: no commits, or a detached `HEAD`. */
const NO_COMPARISON = {
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: false,
  isMergedIntoBase: false,
};

/**
 * Git status of a folder: what is not committed in it, from the folder's one
 * scan, and the branch at its `HEAD` compared with `baseBranch`, which is kept
 * by the commits it compares. Each caller gets its own base.
 */
export function getStatusSummary(
  worktreeCwd: string,
  rawBaseBranch?: string,
  projectCwd?: string,
  options?: StatusSummaryOptions,
): ResultAsync<GitStatusSummary, DomainError> {
  // Security (M7): baseBranch is persisted from user input and passed
  // positionally to git below; a value like `--output=x` would be parsed as an
  // option. Treat an unsafe value as "no base branch" instead of failing the
  // whole status call.
  const baseBranch = isSafeGitRefArg(rawBaseBranch) ? rawBaseBranch : undefined;
  const { onChanged, fresh } = options ?? {};
  const reader = onChanged && tellOnce(sameChanges, () => onChanged());
  const scanned = getCheckoutScan(worktreeCwd, { fresh, onRefreshed: reader?.next });
  const compared = ResultAsync.fromSafePromise(
    compareHead(worktreeCwd, baseBranch, projectCwd ?? worktreeCwd),
  );
  return scanned.andThen((scan) => {
    reader?.serve(scan);
    const uncommitted = { linesAdded: scan.linesAdded, linesDeleted: scan.linesDeleted };
    return compared.map((comparison) => ({
      ...NO_COMPARISON,
      ...comparison,
      dirtyFileCount: scan.files.length,
      ...uncommitted,
      uncommitted,
    }));
  });
}

const sameChanges = (a: WorkingTreeScan, b: WorkingTreeScan) =>
  a.files.length === b.files.length &&
  a.linesAdded === b.linesAdded &&
  a.linesDeleted === b.linesDeleted;

/**
 * The branch checked out in `cwd` against its base. The refs are the
 * repository's, so the folders of one project share their reads and what is
 * kept (`repoCwd`).
 */
async function compareHead(
  cwd: string,
  baseBranch: string | undefined,
  repoCwd: string,
): Promise<Partial<GitStatusSummary>> {
  const branch = (await getCurrentBranch(cwd)).unwrapOr('');
  if (!isSafeGitRefArg(branch) || branch === 'HEAD') return {};
  // Without a base the branch is compared with itself: only its remote counts.
  const pair = { baseBranch: baseBranch ?? branch, branch };
  const [summary] = await reuseCommittedSummaries(repoCwd, [pair], (asked, onPartial) =>
    getCommittedBranchSummary(repoCwd, asked.baseBranch, asked.branch, { onPartial }),
  );
  if (!summary?.isOk()) return {};
  const { againstBase, ...comparison } = summary.value;
  // A branch the base contains may be a new one with no commit yet: while it is
  // checked out it is somebody's place to work, not a merged one.
  return { ...comparison, isMergedIntoBase: false, ...(baseBranch && { againstBase }) };
}

export interface CommittedSummaryOptions {
  /**
   * Called when a git command failed and its part of the summary is a zero
   * nobody counted (a deleted branch, unrelated histories, a killed process).
   */
  onPartial?: () => void;
}

/** What `rev-parse` exits with when the branch has no upstream: an answer, not a failure. */
const NO_UPSTREAM_EXIT_CODE = 128;

/** CLI fallback for `getCommittedBranchSummary`. */
async function cliCommittedSummary(
  cwd: string,
  baseBranch: string,
  branch: string,
  options?: CommittedSummaryOptions,
): Promise<GitStatusSummary> {
  const read = (...args: string[]) => gitRead(args, { cwd, reject: false });
  const [diff, upstream, aheadOfBase, merged] = await Promise.all([
    read('diff', `${baseBranch}...${branch}`, '--numstat'),
    read('rev-parse', '--abbrev-ref', `${branch}@{upstream}`),
    read('rev-list', '--count', `${baseBranch}..${branch}`),
    read('branch', '--merged', baseBranch, '--format=%(refname:short)'),
  ]);

  const remoteBranch = okStdout(upstream);
  const [unpushed, unpulled] = remoteBranch
    ? await Promise.all([
        // Match the History tab: commits on this branch not on any remote ref.
        read('rev-list', '--count', branch, '--not', '--remotes'),
        read('rev-list', '--count', `${branch}..${remoteBranch}`),
      ])
    : [aheadOfBase, null];

  const failed = [diff, aheadOfBase, merged, unpushed, unpulled].some((r) => r && r.exitCode !== 0);
  if (failed || ![0, NO_UPSTREAM_EXIT_CODE].includes(upstream.exitCode)) options?.onPartial?.();

  const lines = sumNumstat(okStdout(diff));
  const againstBase = { linesAdded: lines.added, linesDeleted: lines.deleted };
  return {
    dirtyFileCount: 0,
    unpushedCommitCount: parseCount(unpushed),
    unpulledCommitCount: parseCount(unpulled),
    hasRemoteBranch: remoteBranch !== '',
    isMergedIntoBase: okStdout(merged)
      .split('\n')
      .some((name) => name.trim() === branch),
    ...againstBase,
    againstBase,
  };
}

/**
 * Summary of committed-only changes between baseBranch and branch, computed
 * without touching the working tree. Used for local-mode threads whose branch
 * is NOT currently checked out in the project's working directory, so they
 * can display their own diff stats instead of inheriting whichever branch
 * happens to be checked out right now.
 */
export function getCommittedBranchSummary(
  repoCwd: string,
  baseBranch: string,
  branch: string,
  options?: CommittedSummaryOptions,
): ResultAsync<GitStatusSummary, DomainError> {
  if (!isSafeGitRefArg(baseBranch) || !isSafeGitRefArg(branch)) {
    return errAsync(badRequest(`Invalid git branch: ${baseBranch}...${branch}`));
  }
  return ResultAsync.fromPromise(committedSummary(repoCwd, baseBranch, branch, options), (error) =>
    processError(String(error), 1, ''),
  );
}

async function committedSummary(
  repoCwd: string,
  baseBranch: string,
  branch: string,
  options?: CommittedSummaryOptions,
): Promise<GitStatusSummary> {
  // Native fast path: one in-process pass for the diff base...branch line
  // counts, the merge-base check, and the upstream-existence check; only
  // the rev-list commit counts shell out (gix's rev_walk miscounts when
  // merge commits are involved). CLI fallback below mirrors the original
  // 4-spawn (+2 conditional) shape.
  const native = getNativeGit();
  if (native) {
    try {
      const r = await native.getBranchSummary(repoCwd, baseBranch, branch);
      return {
        dirtyFileCount: 0,
        unpushedCommitCount: r.unpushedCommitCount,
        unpulledCommitCount: r.unpulledCommitCount,
        hasRemoteBranch: r.hasRemoteBranch,
        isMergedIntoBase: r.isMergedIntoBase,
        linesAdded: r.linesAdded,
        linesDeleted: r.linesDeleted,
        againstBase: { linesAdded: r.linesAdded, linesDeleted: r.linesDeleted },
      };
    } catch {
      // Native module failed — fall through to CLI
    }
  }

  return cliCommittedSummary(repoCwd, baseBranch, branch, options);
}

/**
 * Derive a single sync state from a git status summary.
 */
export function deriveGitSyncState(summary: GitStatusSummary): GitSyncState {
  if (summary.dirtyFileCount > 0) return 'dirty';
  if (summary.unpushedCommitCount > 0) return 'unpushed';
  if (summary.isMergedIntoBase) return 'merged';
  if (summary.hasRemoteBranch) return 'pushed';
  return 'clean';
}
