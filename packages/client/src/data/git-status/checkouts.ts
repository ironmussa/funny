import type { Thread } from '@funny/shared';

import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { runsInSandbox } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { heldProjectThreadIds, readThreadRow } from '../threads/read';
import { branchKey } from './keys';
import { checkoutStatsId, getGitStatusData } from './store';

/**
 * The uncommitted changes of a repository's checkouts, as the History graph
 * shows them beside each branch. Every checkout has ONE source in the store:
 *
 * - one a thread works in: the thread's git status, which the prompt's
 *   powerline and the lists show too;
 * - the project's folder of a graph with no thread: the project root's status;
 * - any other: its own row (`checkoutStats`), the only ones the graph asks for.
 */

/** Whose repository a graph shows. */
export interface CheckoutsView {
  threadId: string | undefined;
  /** The project whose root the graph shows, when it shows no thread. */
  projectModeId: string | null;
  /** Names the repository (`graphRepositoryKey`): a project's, or a sandbox's clone. */
  repositoryKey: string;
}

/** A folder of the repository with a branch checked out. */
export interface Checkout {
  branch: string;
  path: string;
  /** The project's folder, not a linked worktree. */
  isMain: boolean;
}

export interface CheckoutChanges {
  /** The checkouts with something uncommitted. */
  stats: BranchUncommittedStatsDTO[];
  /** The other threads whose status it reads, one per checkout. */
  threadIds: string[];
  /** The branches of the checkouts no status covers. */
  uncovered: string[];
}

interface Numbers {
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

function statusNumbers(
  row: { dirtyFileCount: number; linesAdded: number; linesDeleted: number } | undefined,
): Numbers | undefined {
  if (!row) return undefined;
  const { dirtyFileCount: filesChanged, linesAdded, linesDeleted } = row;
  return { filesChanged, linesAdded, linesDeleted };
}

/** Whether this user's runner reports the thread's status with its project's. */
function reportsWithProject(thread: Thread, layer: DataLayer): boolean {
  if (thread.archived || runsInSandbox(thread)) return false;
  return !layer.userId || thread.userId === layer.userId;
}

/** The threads that may work in the repository's checkouts, the graph's own first. */
function repositoryThreads(view: CheckoutsView, layer: DataLayer): Thread[] {
  const own = readThreadRow(view.threadId ?? '', layer);
  // A sandbox has a clone of its own, which no other thread works in.
  if (own && runsInSandbox(own)) return [own];
  const projectId = own?.projectId ?? view.projectModeId;
  const others = projectId ? heldProjectThreadIds(projectId, layer) : [];
  return [
    ...(own ? [own] : []),
    ...others.flatMap((id) => {
      const thread = id === own?.id ? undefined : readThreadRow(id, layer);
      return thread && reportsWithProject(thread, layer) ? [thread] : [];
    }),
  ];
}

/** Whether the thread's git status is the status of this checkout. */
function worksIn(thread: Thread, checkout: Checkout): boolean {
  if (thread.worktreePath) return thread.worktreePath === checkout.path;
  if (thread.mode === 'worktree' || !checkout.isMain) return false;
  // A local thread on a branch that is not checked out reports its commits only.
  return !thread.branch || thread.branch === checkout.branch;
}

/** The checkouts git lists, with the graph's own thread's when it is not among them. */
function withOwnCheckout(checkouts: readonly Checkout[], own: Thread | undefined) {
  if (!own?.branch || checkouts.some((checkout) => worksIn(own, checkout))) return checkouts;
  // A sandbox's clone, or a list that is not loaded yet.
  if (checkouts.some(({ branch }) => branch === own.branch)) return checkouts;
  const isMain = !own.worktreePath && own.mode !== 'worktree';
  return [...checkouts, { branch: own.branch, path: own.worktreePath ?? '', isMain }];
}

/** What the store knows of the uncommitted changes in each checkout. */
export function readCheckoutChanges(
  view: CheckoutsView,
  listed: readonly Checkout[],
  layer: DataLayer = getDataLayer(),
): CheckoutChanges {
  const data = getGitStatusData(layer);
  const threads = repositoryThreads(view, layer);
  const own = threads.find((thread) => thread.id === view.threadId);
  const ownInMain = own ? !own.worktreePath : !view.threadId;
  const changes: CheckoutChanges = { stats: [], threadIds: [], uncovered: [] };

  const isRoot = (checkout: Checkout) => !view.threadId && checkout.isMain;
  const threadIn = (checkout: Checkout) =>
    threads.find((thread) => worksIn(thread, checkout)) ??
    // The graph's own thread, in its sandbox or on a list not loaded yet.
    (listed.includes(checkout) ? undefined : own);

  const numbersOf = (checkout: Checkout): Numbers | undefined => {
    if (isRoot(checkout)) return statusNumbers(data.projects.read(view.projectModeId ?? ''));
    const thread = threadIn(checkout);
    if (!thread) {
      changes.uncovered.push(checkout.branch);
      return data.checkoutStats.read(checkoutStatsId(view.repositoryKey, checkout.branch));
    }
    if (thread !== own) changes.threadIds.push(thread.id);
    const key = data.threadKeys.getSynced(thread.id)?.branchKey ?? branchKey(thread);
    return statusNumbers(data.statuses.read(key));
  };

  for (const checkout of withOwnCheckout(listed, own)) {
    const numbers = numbersOf(checkout);
    if (!numbers || numbers.filesChanged === 0) continue;
    const { filesChanged, linesAdded, linesDeleted } = numbers;
    const isCurrent = checkout.isMain ? ownInMain : checkout.path === (own?.worktreePath ?? '');
    const { branch, path: worktreePath } = checkout;
    changes.stats.push({ branch, worktreePath, isCurrent, filesChanged, linesAdded, linesDeleted });
  }
  return changes;
}
