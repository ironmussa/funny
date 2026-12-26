import { startTransition, useCallback, useEffect, useMemo, useState } from 'react';

import { api } from '@/lib/api';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { createClientLogger } from '@/lib/client-logger';
import { subscribeUncommittedStatsChanged } from '@/lib/git-history-invalidation';
import type { GraphBranchSummary } from '@/lib/graph-refs';

const log = createClientLogger('commit-graph');

/** Joins the parts of the request keys: git branch names never contain a newline. */
const KEY_SEP = '\n';

const EMPTY: ReadonlyMap<string, BranchUncommittedStatsDTO> = new Map();

/** The working-tree fields of the graph's git status (the WIP row's). */
interface WorkingTreeFields {
  state: string;
  dirtyFileCount?: number;
  linesAdded: number;
  linesDeleted: number;
}

/**
 * A key that changes when the stats may have: the graph's git status of this
 * checkout refreshed with other working-tree numbers, or a local branch's tip
 * moved (a commit in any worktree changes what is left uncommitted there).
 */
export function uncommittedStatsRefreshKey(
  status: WorkingTreeFields | undefined,
  summaries: readonly GraphBranchSummary[],
): string {
  const statusKey = status
    ? `${status.state}:${status.dirtyFileCount ?? 0}:${status.linesAdded}:${status.linesDeleted}`
    : '';
  const tips = summaries
    .flatMap((summary) => (summary.localRef ? [`${summary.branch}:${summary.localHash}`] : []))
    .sort();
  return [statusKey, ...tips].join(KEY_SEP);
}

/** Whether two stats of a branch show the same numbers (both absent counts as the same). */
function sameBranchStats(
  a: BranchUncommittedStatsDTO | undefined,
  b: BranchUncommittedStatsDTO | undefined,
): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two stats maps hold the same numbers for the same branches. */
function sameStats(
  a: ReadonlyMap<string, BranchUncommittedStatsDTO>,
  b: ReadonlyMap<string, BranchUncommittedStatsDTO>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [branch, stats] of b) {
    if (!a.has(branch) || !sameBranchStats(a.get(branch), stats)) return false;
  }
  return true;
}

/** Whether an answer may set (or drop) the numbers of a branch. */
type Takes = (branch: string) => boolean;

/**
 * The order requests were made in, since their answers may cross: a branch
 * shows the answer of the last request that asked for it.
 */
function createRequestOrder() {
  let last = 0;
  /** The last answered request for every branch, and those for some since. */
  let full = 0;
  const partial = new Map<string, number>();
  return {
    next: () => ++last,
    /** Notes that `request` (for `branches`, or all) was answered: what it may write. */
    answered(request: number, branches: readonly string[] | undefined): Takes {
      if (request < full) return () => false;
      const newer = new Set<string>();
      for (const [branch, at] of partial) if (at > request) newer.add(branch);
      if (!branches) {
        full = request;
        for (const branch of partial.keys()) if (!newer.has(branch)) partial.delete(branch);
        return (branch) => !newer.has(branch);
      }
      const asked = new Set(branches.filter((branch) => !newer.has(branch)));
      for (const branch of asked) partial.set(branch, request);
      return (branch) => asked.has(branch);
    },
  };
}

/**
 * `shown` with the branches an answer takes replaced by what it says: one that
 * is not in it is clean. The same map when no number changes, since every
 * commit row is memoized on it.
 */
function mergeStats(
  shown: ReadonlyMap<string, BranchUncommittedStatsDTO>,
  answer: readonly BranchUncommittedStatsDTO[],
  takes: Takes,
): ReadonlyMap<string, BranchUncommittedStatsDTO> {
  const merged = new Map([...shown].filter(([branch]) => !takes(branch)));
  for (const entry of answer) if (takes(entry.branch)) merged.set(entry.branch, entry);
  return sameStats(shown, merged) ? shown : merged;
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
 * The uncommitted lines (+added −deleted) of each branch checked out in a
 * worktree of the project (the main checkout included), for its chip in the
 * graph. A branch not checked out anywhere has none. Reloads when the graph's
 * git status refreshes or a local tip moves. The runtime may answer with the
 * last known stats first, and then says which branches changed: only those are
 * asked for again (all of them when it names none).
 */
export function useBranchUncommittedStats({
  visible,
  hasGitContext,
  effectiveThreadId,
  projectModeId,
  repositoryKey,
  status,
  summaries,
}: {
  visible: boolean | undefined;
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  /** The repository whose checkouts are read (`graphRepositoryKey`). */
  repositoryKey: string;
  /** The graph's git status of this checkout (the WIP row's). */
  status: WorkingTreeFields | undefined;
  summaries: readonly GraphBranchSummary[];
}): ReadonlyMap<string, BranchUncommittedStatsDTO> {
  // A string, so loading another page of the graph without moving a tip does
  // not reload.
  const refreshKey = useMemo(
    () => uncommittedStatsRefreshKey(status, summaries),
    [status, summaries],
  );
  const target = effectiveThreadId ? `thread:${effectiveThreadId}` : `project:${projectModeId}`;
  const requestKey = [target, refreshKey].join(KEY_SEP);
  // Wait until the graph log has populated branch summaries: firing on mount
  // with `summaries = []` gets aborted as soon as the commits arrive (~35 ms
  // later) and there are no branch chips to attach stats to until then.
  const enabled =
    !!visible && hasGitContext && summaries.length > 0 && (!!effectiveThreadId || !!projectModeId);
  const [loaded, setLoaded] = useState<{
    /** The repository they are of. */
    of: string;
    stats: ReadonlyMap<string, BranchUncommittedStatsDTO>;
  } | null>(null);

  const [order] = useState(createRequestOrder);
  /** Asks for the stats of `branches`, or of every checkout. */
  const load = useCallback(
    (signal: AbortSignal, branches?: readonly string[]) => {
      const request = order.next();
      const answer = effectiveThreadId
        ? api.getBranchUncommittedStats(effectiveThreadId, signal, branches)
        : api.projectBranchUncommittedStats(projectModeId ?? '', signal, branches);
      answer.then((result) => {
        if (signal.aborted) return;
        if (result.isErr()) {
          if (result.error.message === 'Request aborted') return;
          log.warn('branch-uncommitted-stats load failed', { error: result.error.message });
        }
        // What could not be read again shows no numbers rather than old ones.
        const stats = result.isOk() ? result.value.stats : [];
        const takes = order.answered(request, branches);
        startTransition(() =>
          setLoaded((prev) => ({
            of: repositoryKey,
            stats: mergeStats(prev?.of === repositoryKey ? prev.stats : EMPTY, stats, takes),
          })),
        );
      });
    },
    [order, effectiveThreadId, projectModeId, repositoryKey],
  );

  const viewKey = effectiveThreadId ?? projectModeId;
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    // One request does not cancel another, whose branches nobody else may be
    // asking for. They all end with the view, whose next one asks for every
    // checkout.
    const controller = new AbortController();
    const unsubscribe = subscribeUncommittedStatsChanged((key, branches) => {
      if (key !== viewKey) return;
      if (branches?.length) load(controller.signal, branches);
      else setChanges((count) => count + 1);
    });
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [enabled, viewKey, load]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [enabled, load, requestKey, changes]);

  // The stats are of every checkout of the repository, so while they reload,
  // also for another of its threads, the last ones stay; another repository's
  // never show.
  return enabled && loaded?.of === repositoryKey ? loaded.stats : EMPTY;
}
