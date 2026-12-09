import { useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';
import type { BranchPendingStatsDTO } from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import type { GraphBranchSummary } from '@/lib/graph-refs';

const log = createClientLogger('commit-graph');

/** The runner answers at most this many branches per request. */
const MAX_BRANCHES = 50;

/**
 * The local branches with commits not on origin: ahead of their remote,
 * diverged from it, or never pushed. Sorted, so the list is a stable key.
 */
export function pendingBranches(summaries: readonly GraphBranchSummary[]): string[] {
  return summaries
    .flatMap((summary) =>
      summary.localRef &&
      (summary.state === 'ahead' || summary.state === 'diverged' || summary.state === 'local-only')
        ? [summary.branch]
        : [],
    )
    .sort()
    .slice(0, MAX_BRANCHES);
}

/** Joins the parts of the request keys: git branch names never contain a newline. */
const KEY_SEP = '\n';

const EMPTY: ReadonlyMap<string, BranchPendingStatsDTO> = new Map();

/**
 * Line stats (+added −deleted) of each pending branch's unpushed commits, for
 * its chip in the graph. Reloads when the pending branches or their tips move.
 */
export function useBranchPendingStats({
  visible,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  summaries,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  summaries: readonly GraphBranchSummary[];
}): ReadonlyMap<string, BranchPendingStatsDTO> {
  // Strings, so loading another page of the graph without moving a tip does
  // not reload. Git branch names never contain a newline.
  const branchesKey = useMemo(() => pendingBranches(summaries).join(KEY_SEP), [summaries]);
  // A tip that moves (a new commit, a push) changes the stats under the same name.
  const tipsKey = useMemo(() => {
    const byName = new Map(summaries.map((summary) => [summary.branch, summary]));
    return branchesKey
      .split(KEY_SEP)
      .map((branch) => `${byName.get(branch)?.localHash}:${byName.get(branch)?.remoteHash}`)
      .join(KEY_SEP);
  }, [branchesKey, summaries]);
  const target = effectiveThreadId ? `thread:${effectiveThreadId}` : `project:${projectModeId}`;
  const requestKey = [target, branchesKey, tipsKey].join(KEY_SEP);
  const enabled =
    !!visible && hasGitContext && branchesKey !== '' && (!!effectiveThreadId || !!projectModeId);
  const [loaded, setLoaded] = useState<{
    key: string;
    stats: ReadonlyMap<string, BranchPendingStatsDTO>;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const branches = branchesKey.split(KEY_SEP);
    const controller = new AbortController();
    const request = effectiveThreadId
      ? api.getBranchPendingStats(effectiveThreadId, branches, controller.signal)
      : api.projectBranchPendingStats(projectModeId ?? '', branches, controller.signal);
    request.then((result) => {
      if (controller.signal.aborted) return;
      if (result.isOk()) {
        const stats = new Map(result.value.stats.map((entry) => [entry.branch, entry]));
        setLoaded({ key: requestKey, stats });
      } else if (result.error.message !== 'Request aborted') {
        log.warn('branch-pending-stats load failed', { error: result.error.message });
        setLoaded({ key: requestKey, stats: EMPTY });
      }
    });
    return () => controller.abort();
  }, [enabled, branchesKey, effectiveThreadId, projectModeId, requestKey]);

  // While a moved tip reloads, the last stats of this checkout stay; another
  // checkout's never show.
  return enabled && loaded?.key.startsWith(target + KEY_SEP) ? loaded.stats : EMPTY;
}
