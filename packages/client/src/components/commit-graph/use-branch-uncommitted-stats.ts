import { useEffect, useMemo } from 'react';

import { fetchCheckoutStats } from '@/data/git/actions';
import type { Checkout } from '@/data/git/checkouts';
import { useCheckoutChanges } from '@/data/git/hooks';
import { readThreadRow } from '@/data/threads/read';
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

// SAFETY: the key is a list of checkouts written by the hook below.
const checkoutsIn = (key: string) => JSON.parse(key) as Checkout[];

/**
 * The uncommitted lines (+added −deleted) of each checked-out branch, for its
 * chip in the graph. They are read from the store every other view of a
 * checkout reads (`data/git/checkouts.ts`). Only the ones no thread works in are
 * asked for here: when one is found, when its branch moves, when the runtime
 * says it changed, and every so often, since nothing watches them.
 */
export function useBranchUncommittedStats({
  visible,
  hasGitContext,
  effectiveThreadId: threadId,
  projectModeId,
  checkouts,
  summaries,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** Where each branch is checked out. */
  checkouts: readonly Checkout[];
  summaries: readonly GraphBranchSummary[];
}): ReadonlyMap<string, BranchUncommittedStatsDTO> {
  const enabled = !!visible && hasGitContext && (!!threadId || !!projectModeId);
  const view = useMemo(() => ({ threadId, projectModeId }), [threadId, projectModeId]);
  const { stats, uncovered } = useCheckoutChanges(view, checkouts, enabled);

  // Strings, so that loading another page of the graph asks for nothing.
  const uncoveredKey = JSON.stringify(uncovered);
  const version = useMemo(() => {
    const tips = new Map(summaries.map(({ branch, localHash }) => [branch, localHash ?? '']));
    return checkoutsIn(uncoveredKey)
      .map(({ branch }) => tips.get(branch) ?? '')
      .join(' ');
  }, [uncoveredKey, summaries]);

  useEffect(() => {
    const asked = checkoutsIn(uncoveredKey);
    if (asked.length === 0) return;
    const load = () => void fetchCheckoutStats(view, asked, { version });
    load();
    return setVisibleInterval(load, GIT_SAFETY_POLL_MS);
  }, [view, uncoveredKey, version]);

  useEffect(() => {
    const known = checkoutsIn(uncoveredKey);
    if (known.length === 0) return;
    return subscribeUncommittedStatsChanged((key, changed) => {
      const { threadId: shown, projectModeId: root } = view;
      if (key !== (shown ? readThreadRow(shown)?.projectId : root) && key !== shown) return;
      const asked = changed?.length ? known.filter((c) => changed.includes(c.branch)) : known;
      void fetchCheckoutStats(view, asked, { version, force: true });
    });
  }, [view, uncoveredKey, version]);

  return useMemo(() => new Map(stats.map((entry) => [entry.branch, entry])), [stats]);
}
