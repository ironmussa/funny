import { startTransition, useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';
import type { BranchDiffStatsDTO } from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import { isStashRef, type GraphBranchSummary } from '@/lib/graph-refs';

const log = createClientLogger('commit-graph');

/** Tips asked in one request: they go in its URL, and the runtime takes no more. */
const TIPS_PER_REQUEST = 100;

type StatsByTip = ReadonlyMap<string, BranchDiffStatsDTO>;
const EMPTY: StatsByTip = new Map();

/** The commits the graph's branches point at, here and on the remote, each once. */
export function branchTips(summaries: readonly GraphBranchSummary[]): string[] {
  const tips = new Set<string>();
  for (const { branch, localHash, remoteHash } of summaries) {
    if (isStashRef(branch)) continue;
    if (localHash) tips.add(localHash);
    if (remoteHash) tips.add(remoteHash);
  }
  return [...tips].sort();
}

/**
 * `prev` with the answer for the tips asked: an unchanged entry keeps its
 * reference, and so does the map when nothing changed (commit rows are
 * memoized on them).
 */
export function mergeStats(
  prev: StatsByTip,
  asked: readonly string[],
  answer: readonly BranchDiffStatsDTO[],
): StatsByTip {
  const answered = new Map(answer.map((stats) => [stats.tip, stats]));
  const next = new Map(prev);
  let changed = false;
  for (const tip of asked) {
    const stats = answered.get(tip);
    if (JSON.stringify(stats) === JSON.stringify(prev.get(tip))) continue;
    changed = true;
    if (stats) next.set(tip, stats);
    else next.delete(tip);
  }
  return changed ? next : prev;
}

/**
 * What each branch of the graph changes against the default branch, by the
 * commit it points at. Asked again when a tip moves (the default branch's
 * included) or another page brings new branches; what is known stays shown
 * meanwhile, also for another thread of the same repository.
 */
export function useBranchDiffStats({
  visible,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  repositoryKey,
  summaries,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** The repository the branches are of (`graphRepositoryKey`). */
  repositoryKey: string;
  summaries: readonly GraphBranchSummary[];
}): StatsByTip {
  const tipsKey = useMemo(() => branchTips(summaries).join(','), [summaries]);
  const [loaded, setLoaded] = useState<{ of: string; stats: StatsByTip } | null>(null);

  useEffect(() => {
    if (!visible || !hasGitContext || !tipsKey) return;
    if (!effectiveThreadId && !projectModeId) return;
    const controller = new AbortController();
    const tips = tipsKey.split(',');
    for (let start = 0; start < tips.length; start += TIPS_PER_REQUEST) {
      const asked = tips.slice(start, start + TIPS_PER_REQUEST);
      const request = effectiveThreadId
        ? api.getBranchDiffStats(effectiveThreadId, asked, controller.signal)
        : api.projectBranchDiffStats(projectModeId ?? '', asked, controller.signal);
      void request.then((result) => {
        if (controller.signal.aborted) return;
        if (result.isErr()) {
          log.warn('branch-diff-stats load failed', { error: result.error.message });
          return;
        }
        const answer = result.value.stats;
        startTransition(() =>
          setLoaded((prev) => {
            const known = prev?.of === repositoryKey ? prev.stats : EMPTY;
            const stats = mergeStats(known, asked, answer);
            return prev && stats === prev.stats ? prev : { of: repositoryKey, stats };
          }),
        );
      });
    }
    return () => controller.abort();
  }, [visible, hasGitContext, effectiveThreadId, projectModeId, repositoryKey, tipsKey]);

  return loaded?.of === repositoryKey ? loaded.stats : EMPTY;
}
