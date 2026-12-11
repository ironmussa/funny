import { worktreesApi } from '@/lib/api/worktrees';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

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

/**
 * The branches of a project checked out in a linked worktree
 * (`GET /worktrees?projectId=`), as one shared query per project, so branch
 * pickers can tell a worktree's branch from a plain branch.
 */
export function projectWorktreeBranchesQuery(projectId: string) {
  return {
    queryKey: ['project-worktree-branches', projectId] as const,
    queryFn: async (): Promise<ReadonlySet<string>> =>
      linkedWorktreeBranches(await unwrapResult(worktreesApi.listWorktrees(projectId))),
    staleTime: WORKTREES_STALE_MS,
  };
}

/** Drops the cached listing after a worktree is added or removed, so pickers refetch it. */
export function invalidateProjectWorktreeBranches(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  return layer.queryClient.invalidateQueries({
    queryKey: projectWorktreeBranchesQuery(projectId).queryKey,
  });
}
