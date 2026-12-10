import { useEffect, useMemo, useState } from 'react';

import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { summarizeGraphBranches, type GraphBranchSummary } from '@/lib/graph-refs';
import { useThreadById } from '@/lib/thread-selectors';
import { runsInSandbox } from '@/lib/thread-variant';

const log = createClientLogger('commit-graph');

const EMPTY: ReadonlySet<string> = new Set();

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
 * The project's branches checked out in a linked worktree, so the graph's chip
 * of such a branch shows a worktree icon instead of a branch icon. Reloads
 * when the graph's set of branches changes (a worktree may have been added).
 * A sandbox thread's worktrees are on its sandbox, not the project's runner:
 * none are listed for it.
 */
export function useWorktreeBranches({
  visible,
  threadId,
  projectId: graphProjectId,
  summaries,
}: {
  visible: boolean | undefined;
  /** The graph's thread, when it shows one. */
  threadId: string | undefined;
  projectId: string | null | undefined;
  summaries: readonly GraphBranchSummary[];
}): ReadonlySet<string> {
  const inSandbox = runsInSandbox(useThreadById(threadId));
  const projectId = inSandbox ? null : graphProjectId;
  // Branch names never contain a space.
  const refreshKey = summaries.map((summary) => summary.branch).join(' ');
  const enabled = !!visible && !!projectId;
  const [loaded, setLoaded] = useState<{ projectId: string; branches: ReadonlySet<string> } | null>(
    null,
  );

  useEffect(() => {
    if (!enabled || !projectId) return;
    let cancelled = false;
    void api.listWorktrees(projectId).then((result) => {
      if (cancelled) return;
      if (result.isOk()) {
        setLoaded({ projectId, branches: linkedWorktreeBranches(result.value) });
      } else {
        log.warn('worktree list for graph chips failed', { error: result.error.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, projectId, refreshKey]);

  return enabled && loaded?.projectId === projectId ? loaded.branches : EMPTY;
}

/**
 * The graph's branches (each against origin) and where they are checked out:
 * the uncommitted lines of each checkout, and the branches in a linked
 * worktree (their chip's icon).
 */
export function useBranchCheckouts({
  remoteProjectId,
  entries,
  ...args
}: Omit<Parameters<typeof useBranchUncommittedStats>[0], 'summaries'> & {
  /** The graph's project (the thread's, when it shows one). */
  remoteProjectId: string | null | undefined;
  entries: Parameters<typeof summarizeGraphBranches>[0];
}) {
  const branchSummaries = useMemo(() => summarizeGraphBranches(entries), [entries]);
  const branchSummaryByName = useMemo(
    () => new Map(branchSummaries.map((branch) => [branch.branch, branch])),
    [branchSummaries],
  );
  const branchUncommittedStats = useBranchUncommittedStats({ ...args, summaries: branchSummaries });
  const worktreeBranches = useWorktreeBranches({
    visible: args.visible,
    threadId: args.effectiveThreadId,
    projectId: remoteProjectId,
    summaries: branchSummaries,
  });
  return { branchSummaries, branchSummaryByName, branchUncommittedStats, worktreeBranches };
}
