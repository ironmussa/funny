import type { GitStatusInfo, GitSyncState } from '@funny/shared';
import { isWorktreeRemoved } from '@funny/shared/worktree-state';

import { runsInSandbox } from '@/lib/thread-variant';

import { comparisonKey, threadCheckoutKey, type GitThread } from './keys';

/**
 * The two facts a git status mixes (openspec `git-repository-per-checkout`,
 * D2), and the pure functions that take it apart and join it again:
 *
 * - a CHECKOUT: what is uncommitted in a folder;
 * - a COMPARISON: a branch against its base branch and its remote.
 *
 * A thread's status is its comparison, plus its checkout's changes only when
 * its branch is the one checked out there.
 */

export interface CheckoutState {
  /** The branch at `HEAD`; `undefined` while no answer told it. */
  branch?: string;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
  /** The folder is gone: the counts mean nothing. */
  missing?: true;
}

export interface BranchComparison {
  /** The state with nothing uncommitted. */
  state: GitSyncState;
  unpushedCommitCount: number;
  unpulledCommitCount: number;
  hasRemoteBranch: boolean;
  isMergedIntoBase: boolean;
  /** Committed lines against the base. Absent when the answer did not tell them. */
  linesAdded?: number;
  linesDeleted?: number;
  prNumber: GitStatusInfo['prNumber'];
  prUrl: GitStatusInfo['prUrl'];
  prState: GitStatusInfo['prState'];
  /** The thread's branch was merged away: no folder is its own any more. */
  noCheckout?: true;
}

/** Git status of a project's own folder (no thread). */
export type ProjectGitStatus = Omit<GitStatusInfo, 'threadId' | 'branchKey'>;

/** The runner's `deriveGitSyncState` for a clean tree. */
function cleanState(status: ProjectGitStatus): GitSyncState {
  if (status.state !== 'dirty') return status.state;
  if (status.unpushedCommitCount > 0) return 'unpushed';
  if (status.isMergedIntoBase) return 'merged';
  return status.hasRemoteBranch ? 'pushed' : 'clean';
}

export function changesOf(status: ProjectGitStatus, branch: string | undefined): CheckoutState {
  if (status.dirtyFileCount === 0) {
    return { branch, filesChanged: 0, linesAdded: 0, linesDeleted: 0 };
  }
  const { dirtyFileCount: filesChanged } = status;
  const { linesAdded, linesDeleted } = status.uncommitted ?? status;
  return { branch, filesChanged, linesAdded, linesDeleted };
}

export function comparisonOf(status: ProjectGitStatus): BranchComparison {
  // An older runner does not name the committed lines: they are the ones of a
  // clean answer, and are not told in one with changes.
  const unnamed = !status.uncommitted && status.dirtyFileCount === 0 ? status : undefined;
  const committed = status.againstBase ?? unnamed;
  return {
    state: cleanState(status),
    unpushedCommitCount: status.unpushedCommitCount,
    unpulledCommitCount: status.unpulledCommitCount,
    hasRemoteBranch: status.hasRemoteBranch,
    isMergedIntoBase: status.isMergedIntoBase,
    linesAdded: committed?.linesAdded,
    linesDeleted: committed?.linesDeleted,
    prNumber: status.prNumber,
    prUrl: status.prUrl,
    prState: status.prState,
  };
}

/**
 * A comparison with the changes of the checkout it is shown with, if any. The
 * lines are the checkout's own, also when it has none: the committed ones are
 * shown only for a branch with no folder to look at.
 */
export function joinStatus(
  comparison: BranchComparison,
  changes: CheckoutState | undefined,
): ProjectGitStatus {
  const filesChanged = changes?.filesChanged ?? 0;
  const lines = changes ?? comparison;
  return {
    state: filesChanged > 0 ? 'dirty' : comparison.state,
    dirtyFileCount: filesChanged,
    unpushedCommitCount: comparison.unpushedCommitCount,
    unpulledCommitCount: comparison.unpulledCommitCount,
    hasRemoteBranch: comparison.hasRemoteBranch,
    isMergedIntoBase: comparison.isMergedIntoBase,
    linesAdded: lines.linesAdded ?? 0,
    linesDeleted: lines.linesDeleted ?? 0,
    prNumber: comparison.prNumber,
    prUrl: comparison.prUrl,
    prState: comparison.prState,
  };
}

/** The status of a checkout that is gone: no counts, so the ones shown before go away. */
export const MISSING_CHECKOUT: ProjectGitStatus = {
  state: 'clean',
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: false,
  isMergedIntoBase: false,
  linesAdded: 0,
  linesDeleted: 0,
  worktreeMissing: true,
};

/**
 * Whether the thread shows its folder's changes. A folder of its own always;
 * the project's, which its threads share, only with its branch checked out.
 */
function showsChanges(thread: GitThread, key: string, checkout: CheckoutState): boolean {
  if (!isProjectRoot(thread, key) || !thread.branch) return true;
  return checkout.branch === thread.branch;
}

const isProjectRoot = (thread: GitThread, key: string) => key === `${thread.projectId}:root`;

/** Whether the thread has nothing to show or ask: scratch, or its worktree is not made yet. */
export function hasNoGitState(thread: GitThread, viewerId: string | null): boolean {
  // A removed worktree's branch and pull request are still worth showing.
  return threadCheckoutKey(thread, viewerId) === null && !isWorktreeRemoved(toRow(thread));
}

/** Read one entry by key, from wherever the caller keeps them. */
interface EntryReader {
  checkout(key: string): CheckoutState | undefined;
  comparison(key: string): BranchComparison | undefined;
}

/** What the views show for a thread; `undefined` until its comparison is known. */
export function threadStatus(
  thread: GitThread,
  viewerId: string | null,
  read: EntryReader,
): GitStatusInfo | undefined {
  if (hasNoGitState(thread, viewerId)) return undefined;
  const key = threadCheckoutKey(thread, viewerId);
  const branchKey = comparisonKey(thread, viewerId);
  const checkout = key ? read.checkout(key) : undefined;
  if (checkout?.missing) return { threadId: thread.id, branchKey, ...MISSING_CHECKOUT };
  const comparison = read.comparison(branchKey);
  if (!comparison) return undefined;
  const shown =
    key && checkout && !comparison.noCheckout && showsChanges(thread, key, checkout)
      ? checkout
      : undefined;
  return { threadId: thread.id, branchKey, ...joinStatus(comparison, shown) };
}

/**
 * What an answer describes. A `project` answer (one request for many threads)
 * compares each thread's branch and reports the project folder's changes only
 * on the threads whose branch is checked out there. A `folder` answer (one
 * thread's request, or an event) is always about the thread's folder, whatever
 * is checked out in it.
 */
export type AnswerKind = 'project' | 'folder';

/** The entries one thread's status writes. */
export interface PlacedStatus {
  checkout?: { key: string; state: CheckoutState };
  comparison?: { key: string; value: BranchComparison; onlyIfUnknown?: true };
  /** The answer proves this branch is the one checked out in the project's folder. */
  provenHead?: string;
  /** The answer compared another branch than the thread's: ask for the thread's. */
  askAgain?: true;
}

/** Whether an answer of this kind can tell something of the thread. */
function isAbout(thread: GitThread, viewerId: string | null, kind: AnswerKind): boolean {
  // The project's runner cannot see a sandbox: what it says is about its own folder.
  if (kind === 'project' && runsInSandbox(thread)) return false;
  return !hasNoGitState(thread, viewerId);
}

/** Take a thread's status apart. `head`: the branch known to be checked out in the project's folder. */
export function placeStatus(
  thread: GitThread,
  viewerId: string | null,
  status: GitStatusInfo,
  kind: AnswerKind,
  head: string | undefined,
): PlacedStatus {
  if (!isAbout(thread, viewerId, kind)) return {};
  const key = threadCheckoutKey(thread, viewerId);
  const comparison = { key: comparisonKey(thread, viewerId), value: comparisonOf(status) };
  if (key && status.worktreeMissing) {
    return { checkout: { key, state: { ...changesOf(status, undefined), missing: true } } };
  }
  if (!key) return { comparison };
  // The runner's key of a thread whose branch was merged and removed.
  if (status.branchKey === `tid:${thread.id}`) {
    return { comparison: { ...comparison, value: { ...comparison.value, noCheckout: true } } };
  }
  const branch = thread.branch ?? undefined;
  const changes = (at: string | undefined) => ({ key, state: changesOf(status, at) });
  if (!isProjectRoot(thread, key)) return { checkout: changes(branch), comparison };
  if (kind === 'folder') {
    const elsewhere = !!branch && !!head && head !== branch;
    if (elsewhere) return { checkout: changes(head), askAgain: true };
    return { checkout: changes(head ?? branch), comparison };
  }
  if (!branch) return { comparison: { ...comparison, onlyIfUnknown: true } };
  const { proven, checkedOut } = checkedOutIn(status, branch, head);
  if (!checkedOut) return { comparison };
  return { checkout: changes(branch), comparison, ...(proven && { provenHead: branch }) };
}

/**
 * Whether a `project` answer's branch is the one checked out in the project's
 * folder. Only that one has uncommitted lines to tell; an older runner says so
 * just by having some, and otherwise only the known head tells.
 */
function checkedOutIn(status: GitStatusInfo, branch: string, head: string | undefined) {
  const proven = !!status.uncommitted || status.dirtyFileCount > 0;
  return { proven, checkedOut: proven || (!status.againstBase && head === branch) };
}

type WorktreeRow = NonNullable<Parameters<typeof isWorktreeRemoved>[0]>;

function toRow({ mode, worktreePath, runtime, status }: GitThread): WorktreeRow {
  return { mode, worktreePath, runtime, status };
}
