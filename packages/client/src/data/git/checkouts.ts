import type { Thread } from '@funny/shared';
import {
  normalizeCheckoutPath,
  rootCheckoutKey,
  worktreeCheckoutKey,
} from '@funny/shared/git-checkout';

import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { runsInSandbox } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { heldProjectThreadIds, readThreadRow } from '../threads/read';
import { isAskedWithProject, threadCheckoutKey, threadCheckoutScope } from './keys';
import { getGitData } from './store';

/**
 * The uncommitted changes of a repository's checkouts, as the History graph
 * shows them beside each branch: the same rows every other view shows. The
 * graph asks only for the checkouts no other request covers.
 */

/** Whose repository a graph shows. */
export interface CheckoutsView {
  threadId: string | undefined;
  /** The project whose root the graph shows, when it shows no thread. */
  projectModeId: string | null;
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
  /** The other threads whose status covers one, one per checkout. */
  threadIds: string[];
  /** The checkouts no status covers. */
  uncovered: Checkout[];
}

/** Whose folders the graph's checkouts are. */
export function checkoutsScope(view: CheckoutsView, layer: DataLayer): string {
  const own = readThreadRow(view.threadId ?? '', layer);
  return own ? threadCheckoutScope(own, layer.userId) : (view.projectModeId ?? '');
}

/** The threads whose status may cover a checkout, the graph's own first. */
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
      return thread && isAskedWithProject(thread, layer.userId) ? [thread] : [];
    }),
  ];
}

/** Whether the thread's status tells what is uncommitted in this checkout. */
function covers(thread: Thread, checkout: Checkout): boolean {
  if (thread.worktreePath) {
    return normalizeCheckoutPath(thread.worktreePath) === normalizeCheckoutPath(checkout.path);
  }
  if (thread.mode === 'worktree' || !checkout.isMain) return false;
  // A local thread on a branch that is not checked out reports its commits only.
  return !thread.branch || thread.branch === checkout.branch;
}

/** The checkouts git lists, with the graph's own thread's when it is not among them. */
function withOwnCheckout(listed: readonly Checkout[], own: Thread | undefined) {
  if (!own?.branch || listed.some((checkout) => covers(own, checkout))) return listed;
  const isMain = !own.worktreePath && own.mode !== 'worktree';
  // Its branch is elsewhere, or its folder has another branch checked out.
  if (listed.some((at) => at.branch === own.branch || (isMain && at.isMain))) return listed;
  // A sandbox's clone, or a list that is not loaded yet.
  return [...listed, { branch: own.branch, path: own.worktreePath ?? '', isMain }];
}

/** Where the changes of a checkout are kept: with the thread that covers it, or by its folder. */
function rowKey(
  { path, isMain }: Checkout,
  thread: Thread | undefined,
  scope: string,
  layer: DataLayer,
): string {
  const ofThread = thread && threadCheckoutKey(thread, layer.userId);
  return ofThread ?? (isMain ? rootCheckoutKey(scope) : worktreeCheckoutKey(scope, path));
}

/** What the store knows of the uncommitted changes in each checkout. */
export function readCheckoutChanges(
  view: CheckoutsView,
  listed: readonly Checkout[],
  layer: DataLayer = getDataLayer(),
): CheckoutChanges {
  const { checkouts } = getGitData(layer);
  const threads = repositoryThreads(view, layer);
  const own = threads.find((thread) => thread.id === view.threadId);
  const scope = checkoutsScope(view, layer);
  const changes: CheckoutChanges = { stats: [], threadIds: [], uncovered: [] };

  /** The thread whose status covers the checkout, the graph's own first. */
  const coverOf = (checkout: Checkout) =>
    threads.find((thread) => covers(thread, checkout)) ??
    // The graph's own thread, in its sandbox or on a list not loaded yet.
    (listed.includes(checkout) ? undefined : own);
  /** With no thread, the project's own status covers its folder. */
  const needsGraph = ({ isMain }: Checkout) => !!view.threadId || !isMain;

  const ownPath = normalizeCheckoutPath(own?.worktreePath ?? '');
  for (const checkout of withOwnCheckout(listed, own)) {
    const thread = coverOf(checkout);
    if (!thread && needsGraph(checkout)) changes.uncovered.push(checkout);
    if (thread && thread !== own) changes.threadIds.push(thread.id);
    const row = checkouts.read(rowKey(checkout, thread, scope, layer));
    if (!row || row.filesChanged === 0) continue;
    const { branch, path: worktreePath, isMain } = checkout;
    const isCurrent = isMain ? !ownPath : normalizeCheckoutPath(worktreePath) === ownPath;
    const { filesChanged, linesAdded, linesDeleted } = row;
    changes.stats.push({ branch, worktreePath, isCurrent, filesChanged, linesAdded, linesDeleted });
  }
  return changes;
}
