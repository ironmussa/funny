import type { Thread } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';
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
  // The threads list changes on every patch of a row (status, cost, last
  // message while an agent runs). Only these fields matter here, so the map,
  // and the context every commit row is memoized on, change only with them.
  const worktreeThreadsKey = useMemo(() => JSON.stringify(worktreeThreadsOf(threads)), [threads]);
  const threadByWorktreePath = useMemo(
    () => new Map<string, WorktreeThread>(JSON.parse(worktreeThreadsKey)),
    [worktreeThreadsKey],
  );
  return useMemo(() => {
    if (!projectId) return null;
    return {
      projectId,
      defaultBranch,
      mainCheckoutBranch: checkouts.mainBranch,
      worktreePathByBranch: checkouts.pathByBranch,
      threadByWorktreePath,
    };
  }, [projectId, defaultBranch, checkouts, threadByWorktreePath]);
}

/** The funny threads working in a worktree, by worktree path, as the clean-ups read them. */
function worktreeThreadsOf(threads: readonly Thread[]): [string, WorktreeThread][] {
  const entries: [string, WorktreeThread][] = [];
  for (const thread of threads) {
    if (thread.archived || !thread.worktreePath) continue;
    entries.push([
      thread.worktreePath,
      {
        id: thread.id,
        title: threadDisplayTitle(thread.title),
        active: ACTIVE_STATUSES.has(thread.status),
      },
    ]);
  }
  return entries;
}
