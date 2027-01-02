import { useMemo } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useGraphLayout } from '@/components/commit-graph/use-graph-layout';
import { useGraphMetrics } from '@/hooks/use-graph-metrics';
import type { GitRebaseReflogEventDTO } from '@/lib/api/git';
import { renderedGraphLaneCount } from '@/lib/commit-graph-layout';
import { commitMatchesFilters, type CommitSyncFilter } from '@/lib/git-history-search';
import {
  graphNodeForkedFromRefLabels,
  graphNodeParentLabels,
  graphNodeParentRefLabels,
  inferUnpulledHashesFromGraphEntries,
} from '@/lib/graph-refs';
import { indexRebaseEventsByHash, inferRebaseCopyLinks } from '@/lib/rebase-events';
import { layoutRebaseRails, outerRebaseRailCount } from '@/lib/rebase-link-path';

/**
 * What the graph shows for the loaded entries and active filters: the rows that
 * pass the filters, their lane layout, the rebase-copy links and the node
 * tooltip labels.
 */
export function useGraphView({
  entries,
  searchQuery,
  caseSensitive = false,
  syncFilter,
  authors,
  unpushed,
  unpulled,
  rebaseEvents,
  focusTip,
  defaultBranch,
}: {
  entries: GraphEntry[];
  searchQuery: string;
  /** Match the search query's exact case. */
  caseSensitive?: boolean;
  syncFilter: CommitSyncFilter;
  authors: string[];
  unpushed: Set<string>;
  unpulled: Set<string>;
  rebaseEvents: GitRebaseReflogEventDTO[];
  /** Tip of the branch the graph is focused on, kept on the first lane. */
  focusTip: string | null;
  /** The project's default branch: the first lane is its, unless one is focused. */
  defaultBranch: string | null;
}) {
  const isFiltering = searchQuery.trim().length > 0 || syncFilter !== 'all' || authors.length > 0;
  const inferredUnpulled = useMemo(() => inferUnpulledHashesFromGraphEntries(entries), [entries]);
  const displayEntries = useMemo(
    () =>
      isFiltering
        ? entries.filter((entry) =>
            commitMatchesFilters(
              entry,
              searchQuery,
              syncFilter,
              unpushed,
              unpulled,
              inferredUnpulled,
              authors,
              caseSensitive,
            ),
          )
        : entries,
    [
      entries,
      searchQuery,
      caseSensitive,
      syncFilter,
      authors,
      isFiltering,
      unpushed,
      unpulled,
      inferredUnpulled,
    ],
  );
  const rebaseEventsByHash = useMemo(() => indexRebaseEventsByHash(rebaseEvents), [rebaseEvents]);
  const rebaseCopyLinks = useMemo(
    () => (isFiltering ? [] : inferRebaseCopyLinks(rebaseEvents, displayEntries)),
    [displayEntries, isFiltering, rebaseEvents],
  );
  const rebaseParentRefLabelByHash = useMemo(
    () => graphNodeParentRefLabels(rebaseCopyLinks, displayEntries),
    [displayEntries, rebaseCopyLinks],
  );
  const forkedFromRefLabelByHash = useMemo(
    () => (isFiltering ? new Map<string, string>() : graphNodeForkedFromRefLabels(displayEntries)),
    [displayEntries, isFiltering],
  );
  const parentLabelByHash = useMemo(() => graphNodeParentLabels(displayEntries), [displayEntries]);

  const { layout, branchColorByLabel } = useGraphLayout(displayEntries, isFiltering, {
    focusTip,
    defaultBranch,
  });
  const { laneWidth } = useGraphMetrics();
  const laneCount = renderedGraphLaneCount(layout.laneCount);
  const rebaseRails = useMemo(
    () =>
      layoutRebaseRails(
        rebaseCopyLinks,
        displayEntries.map((entry) => entry.hash),
        layout.rows,
        laneCount,
      ),
    [displayEntries, laneCount, layout.rows, rebaseCopyLinks],
  );

  return {
    isFiltering,
    inferredUnpulled,
    displayEntries,
    rebaseEventsByHash,
    rebaseRails,
    rebaseParentRefLabelByHash,
    forkedFromRefLabelByHash,
    parentLabelByHash,
    layout,
    branchColorByLabel,
    laneCount,
    gutterWidth: (laneCount + outerRebaseRailCount(rebaseRails, laneCount)) * laneWidth,
  };
}

export type GraphView = ReturnType<typeof useGraphView>;
