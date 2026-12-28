import type { Thread } from '@funny/shared';
import { checkoutKey, checkoutScope, type ThreadPlace } from '@funny/shared/git-checkout';

import { isScratch, runsInSandbox } from '@/lib/thread-variant';

/**
 * Which Git entries a thread reads: the checkout it works in, and the
 * comparison of its branch with its base. Pure: no state lives here.
 */

/** What of a thread says where its Git state is. */
export type GitThread = Pick<Thread, 'id' | 'projectId'> & {
  mode?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  worktreePath?: string | null;
  runtime?: string | null;
  status?: string | null;
  isScratch?: boolean;
  userId?: string | null;
  archived?: boolean;
};

function placeOf(thread: GitThread, viewerId: string | null): ThreadPlace {
  const { id, projectId, mode, worktreePath, userId } = thread;
  return {
    id,
    projectId,
    mode,
    worktreePath,
    sandbox: runsInSandbox(thread),
    scratch: isScratch(thread),
    shared: !!viewerId && !!userId && userId !== viewerId,
  };
}

/** Whose folders the thread's repository has (`checkoutScope`). */
export function threadCheckoutScope(thread: GitThread, viewerId: string | null): string {
  return checkoutScope(placeOf(thread, viewerId));
}

/** The checkout the thread works in (`checkoutKey`), `null` when it has none. */
export function threadCheckoutKey(thread: GitThread, viewerId: string | null): string | null {
  return checkoutKey(placeOf(thread, viewerId));
}

/**
 * A branch against a base, in one repository. A thread that names no branch
 * (it follows its folder's `HEAD`, or its branch was merged away) has a
 * comparison of its own.
 */
export function comparisonKey(thread: GitThread, viewerId: string | null): string {
  if (!thread.branch) return `thread:${thread.id}`;
  // Git branch names hold no `..`.
  return `${threadCheckoutScope(thread, viewerId)}:${thread.branch}..${thread.baseBranch ?? ''}`;
}

/** The comparison of whatever the project's folder has checked out. */
export function projectComparisonKey(projectId: string): string {
  return `project:${projectId}`;
}

/**
 * Whether the project's request (one for all its threads) answers about the
 * thread: not for a sandbox, another user's or an archived one, nor for one that
 * names no branch, which only a look at its folder can tell.
 */
export function isAskedWithProject(thread: GitThread, viewerId: string | null): boolean {
  if (runsInSandbox(thread) || thread.archived || !thread.branch) return false;
  return threadCheckoutScope(thread, viewerId) === thread.projectId;
}
