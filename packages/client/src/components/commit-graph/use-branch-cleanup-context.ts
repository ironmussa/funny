import { useMemo } from 'react';

import type { ProjectCheckouts } from '@/components/commit-graph/use-worktree-branches';
import { useProjectDefaultBranch } from '@/data/projects/hooks';
import type { BranchCleanupContext, WorktreeThread } from '@/lib/branch-cleanup';
import { useThreadsForProject } from '@/lib/thread-selectors';

/** Archiving a thread in one of these keeps its worktree (the server's rule). */
const ACTIVE_STATUSES = new Set(['setting_up', 'pending', 'running', 'waiting']);

/**
 * What the graph's ⋮ menu needs to offer branch clean-ups: the default branch,
 * the project's checkouts and the funny threads working in its worktrees.
 * Null without a project (a sandbox thread's graph lists no checkouts).
 */
export function useBranchCleanupContext(
  projectId: string | null | undefined,
  checkouts: ProjectCheckouts,
  enabled: boolean,
): BranchCleanupContext | null {
  const defaultBranch = useProjectDefaultBranch(projectId, enabled);
  const threads = useThreadsForProject(projectId ?? '');
  return useMemo(() => {
    if (!projectId) return null;
    const threadByWorktreePath = new Map<string, WorktreeThread>();
    for (const thread of threads) {
      if (thread.archived || !thread.worktreePath) continue;
      threadByWorktreePath.set(thread.worktreePath, {
        id: thread.id,
        title: thread.title,
        active: ACTIVE_STATUSES.has(thread.status),
      });
    }
    return {
      projectId,
      defaultBranch,
      mainCheckoutBranch: checkouts.mainBranch,
      worktreePathByBranch: checkouts.pathByBranch,
      threadByWorktreePath,
    };
  }, [projectId, defaultBranch, checkouts, threads]);
}
