import { worktreesApi } from '@/lib/api/worktrees';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The checkouts of a project (`GET /worktrees?projectId=`): one shared query,
 * which the Worktrees tool, the History graph and the branch pickers read.
 */

/** Worktrees change when a thread is created or cleaned up. */
const WORKTREES_STALE_MS = 10_000;

/** The branches checked out in a linked worktree (never the main checkout's). */
export function linkedWorktreeBranches(
  worktrees: readonly { branch?: string; isMain: boolean }[],
): ReadonlySet<string> {
  const branches = new Set<string>();
  for (const worktree of worktrees) {
    if (!worktree.isMain && worktree.branch) branches.add(worktree.branch);
  }
  return branches;
}

export function projectWorktreesQuery(projectId: string) {
  return {
    queryKey: ['project-worktrees', projectId] as const,
    queryFn: () => unwrapResult(worktreesApi.listWorktrees(projectId)),
    staleTime: WORKTREES_STALE_MS,
  };
}

const reloading = new WeakMap<DataLayer, Map<string, Promise<void>>>();

/**
 * A worktree was added or removed, or a checkout may be on another branch: the
 * views that show the list read it again. Several views that notice the same
 * change at once make one request.
 */
export function worktreesMayHaveChanged(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const pending = reloading.get(layer) ?? new Map<string, Promise<void>>();
  reloading.set(layer, pending);
  const known = pending.get(projectId);
  if (known) return known;
  const reload = Promise.resolve().then(async () => {
    pending.delete(projectId);
    const { queryKey } = projectWorktreesQuery(projectId);
    // A list being read now may lack the change, whether or not a view shows it.
    await layer.queryClient.cancelQueries({ queryKey, exact: true });
    await layer.queryClient.invalidateQueries({ queryKey, exact: true });
  });
  pending.set(projectId, reload);
  return reload;
}
