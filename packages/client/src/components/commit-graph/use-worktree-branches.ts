import { useCallback, useEffect, useMemo, useState } from 'react';

import { useBranchCleanupContext } from '@/components/commit-graph/use-branch-cleanup-context';
import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import type { Checkout } from '@/data/git-status/checkouts';
import { useProjectCurrentBranch } from '@/data/projects/hooks';
import { useGitHistoryChanged } from '@/hooks/use-git-history-changed';
import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { summarizeGraphBranches, type GraphBranchSummary } from '@/lib/graph-refs';
import { useThreadById } from '@/lib/thread-selectors';
import { runsInSandbox } from '@/lib/thread-variant';

const log = createClientLogger('commit-graph');

/** A project's checkouts as the graph uses them. */
export interface ProjectCheckouts {
  /** Branches checked out in a linked worktree (their chip shows a worktree icon). */
  branches: ReadonlySet<string>;
  /** Branch → path of the linked worktree it is checked out in. */
  pathByBranch: ReadonlyMap<string, string>;
  /** The branch of the main checkout, when it is on one. */
  mainBranch: string | null;
}

type WorktreeRow = { path: string; branch?: string; isMain: boolean };

const NO_WORKTREES: readonly WorktreeRow[] = [];

/** The project's checkouts from its worktree list (a detached worktree has no branch). */
export function projectCheckouts(worktrees: readonly WorktreeRow[]): ProjectCheckouts {
  const pathByBranch = new Map<string, string>();
  let mainBranch: string | null = null;
  for (const worktree of worktrees) {
    if (worktree.isMain) mainBranch = worktree.branch ?? null;
    else if (worktree.branch) pathByBranch.set(worktree.branch, worktree.path);
  }
  return { branches: new Set(pathByBranch.keys()), pathByBranch, mainBranch };
}

/**
 * The project's checkouts: the branches in a linked worktree (their chip shows
 * a worktree icon instead of a branch icon) with their paths, and the main
 * checkout's branch. Reloads when the graph's set of branches changes (a
 * worktree may have been added), when a ref of the repository moved (a checkout
 * may be on another branch now) and on `reload`. A sandbox thread's worktrees
 * are on its sandbox, not the project's runner: none are listed for it.
 */
function useProjectCheckouts({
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
}) {
  const inSandbox = runsInSandbox(useThreadById(threadId));
  const projectId = inSandbox ? null : graphProjectId;
  // Branch names never contain a space.
  const currentBranch = useProjectCurrentBranch(projectId);
  const refreshKey = [currentBranch, ...summaries.map((summary) => summary.branch)].join(' ');
  // Wait until branch summaries exist: firing on mount with `summaries = []`
  // would immediately refetch when the graph commits arrive and populate `refreshKey`.
  const enabled = !!visible && !!projectId && summaries.length > 0;
  const [loaded, setLoaded] = useState<{
    projectId: string;
    worktrees: readonly WorktreeRow[];
  } | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    if (!enabled || !projectId) return;
    let cancelled = false;
    void api.listWorktrees(projectId).then((result) => {
      if (cancelled) return;
      if (result.isOk()) {
        const worktrees = result.value.map(({ path, branch, isMain }) => ({
          path,
          branch,
          isMain,
        }));
        // The commit rows are memoized on it: the same list keeps its identity.
        setLoaded((prev) =>
          prev?.projectId === projectId &&
          JSON.stringify(prev.worktrees) === JSON.stringify(worktrees)
            ? prev
            : { projectId, worktrees },
        );
      } else {
        log.warn('worktree list for graph chips failed', { error: result.error.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, projectId, refreshKey, reloads]);

  const reload = useCallback(() => setReloads((n) => n + 1), []);
  useGitHistoryChanged(threadId, threadId ? null : (projectId ?? null), reload);
  const worktrees = enabled && loaded?.projectId === projectId ? loaded.worktrees : NO_WORKTREES;
  const checkouts = useMemo(() => projectCheckouts(worktrees), [worktrees]);
  return { worktrees, checkouts, reload };
}

/**
 * The graph's branches (each against origin) and where they are checked out:
 * the uncommitted lines of each checkout, the branches in a linked worktree
 * (their chip's icon), and what the ⋮ menu needs to clean them up.
 */
export function useBranchCheckouts({
  remoteProjectId,
  entries,
  refreshLog,
  ...args
}: Omit<Parameters<typeof useBranchUncommittedStats>[0], 'summaries' | 'checkouts'> & {
  /** The graph's project (the thread's, when it shows one). */
  remoteProjectId: string | null | undefined;
  entries: Parameters<typeof summarizeGraphBranches>[0];
  /** Reloads the graph log (after a worktree or branch is removed). */
  refreshLog: () => void;
}) {
  const branchSummaries = useMemo(() => summarizeGraphBranches(entries), [entries]);
  const branchSummaryByName = useMemo(
    () => new Map(branchSummaries.map((branch) => [branch.branch, branch])),
    [branchSummaries],
  );
  const {
    worktrees,
    checkouts,
    reload: reloadCheckouts,
  } = useProjectCheckouts({
    visible: args.visible,
    threadId: args.effectiveThreadId,
    projectId: remoteProjectId,
    summaries: branchSummaries,
  });
  const checkedOut = useMemo(
    () =>
      worktrees.flatMap(({ path, branch, isMain }): Checkout[] =>
        branch ? [{ branch, path, isMain }] : [],
      ),
    [worktrees],
  );
  const branchUncommittedStats = useBranchUncommittedStats({
    ...args,
    checkouts: checkedOut,
    summaries: branchSummaries,
  });
  const branchCleanupContext = useBranchCleanupContext(
    remoteProjectId,
    checkouts,
    !!args.visible && args.hasGitContext,
  );
  const onAfterBranchCleanup = useCallback(() => {
    refreshLog();
    reloadCheckouts();
  }, [refreshLog, reloadCheckouts]);
  // The props every commit row shares, apart from the stats: those change
  // while an agent edits a checkout, and each row compares only its own
  // branches' (see GraphCommitList), so they must not renew this object.
  const checkoutRowProps = useMemo(
    () => ({
      branchSummaryByName,
      worktreeBranches: checkouts.branches,
      branchCleanupContext,
      onAfterBranchCleanup,
    }),
    [branchSummaryByName, checkouts.branches, branchCleanupContext, onAfterBranchCleanup],
  );
  return { branchSummaries, branchUncommittedStats, checkoutRowProps };
}
