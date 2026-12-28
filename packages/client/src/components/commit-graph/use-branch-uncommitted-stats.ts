import { useEffect, useMemo } from 'react';

import { fetchCheckoutStats } from '@/data/git-status/actions';
import type { Checkout } from '@/data/git-status/checkouts';
import { useCheckoutChanges } from '@/data/git-status/hooks';
import { GIT_SAFETY_POLL_MS } from '@/hooks/use-git-safety-poll';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { subscribeUncommittedStatsChanged } from '@/lib/git-history-invalidation';
import type { GraphBranchSummary } from '@/lib/graph-refs';
import { setVisibleInterval } from '@/lib/visible-interval';

/** Whether two stats of a branch show the same numbers (both absent counts as the same). */
function sameBranchStats(
  a: BranchUncommittedStatsDTO | undefined,
  b: BranchUncommittedStatsDTO | undefined,
): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether two stats maps show the same numbers for these branches: a commit row
 * shows only its own branches' stats, so a change elsewhere does not render it.
 */
export function sameStatsForBranches(
  branches: readonly string[],
  a: ReadonlyMap<string, BranchUncommittedStatsDTO> | undefined,
  b: ReadonlyMap<string, BranchUncommittedStatsDTO> | undefined,
): boolean {
  if (a === b) return true;
  return branches.every((branch) => sameBranchStats(a?.get(branch), b?.get(branch)));
}

/**
 * The uncommitted lines (+added −deleted) of each checked-out branch, for its
 * chip in the graph. They are read from the git status store, where a checkout
 * a thread works in has the status every other view shows
 * (`data/git-status/checkouts.ts`). Only the checkouts no thread works in are
 * asked for here: when one is found, when its branch moves, when the runtime
 * says it changed, and every so often, since nothing watches them.
 */
export function useBranchUncommittedStats({
  visible,
  hasGitContext,
  effectiveThreadId: threadId,
  projectModeId,
  repositoryKey,
  checkouts,
  summaries,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** The repository whose checkouts are read (`graphRepositoryKey`). */
  repositoryKey: string;
  /** Where each branch is checked out. */
  checkouts: readonly Checkout[];
  summaries: readonly GraphBranchSummary[];
}): ReadonlyMap<string, BranchUncommittedStatsDTO> {
  const enabled = !!visible && hasGitContext && (!!threadId || !!projectModeId);
  const view = useMemo(
    () => ({ threadId, projectModeId, repositoryKey }),
    [threadId, projectModeId, repositoryKey],
  );
  const { stats, uncovered } = useCheckoutChanges(view, checkouts, enabled);

  // Strings, so that loading another page of the graph asks for nothing.
  const branchesKey = uncovered.join('\n');
  const version = useMemo(() => {
    const tips = new Map(summaries.map(({ branch, localHash }) => [branch, localHash ?? '']));
    return branchesKey
      .split('\n')
      .map((branch) => tips.get(branch) ?? '')
      .join(' ');
  }, [branchesKey, summaries]);

  useEffect(() => {
    if (!branchesKey) return;
    const branches = branchesKey.split('\n');
    const load = () => void fetchCheckoutStats(view, branches, { version });
    load();
    return setVisibleInterval(load, GIT_SAFETY_POLL_MS);
  }, [view, branchesKey, version]);

  useEffect(() => {
    if (!branchesKey) return;
    const branches = branchesKey.split('\n');
    return subscribeUncommittedStatsChanged((key, changed) => {
      if (key !== (view.threadId ?? view.projectModeId)) return;
      const asked = changed?.length ? branches.filter((b) => changed.includes(b)) : branches;
      void fetchCheckoutStats(view, asked, { version, force: true });
    });
  }, [view, branchesKey, version]);

  return useMemo(() => new Map(stats.map((entry) => [entry.branch, entry])), [stats]);
}
