import type { VirtualItem } from '@tanstack/react-virtual';
import { memo, useMemo } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import {
  GraphCommitRow,
  type GraphCommitRowOwnProps,
  type GraphCommitRowSharedProps,
} from '@/components/commit-graph/GraphCommitRow';
import {
  RebaseCopyLinksOverlay,
  renderedRangeOf,
} from '@/components/commit-graph/RebaseCopyLinksOverlay';
import { sameStatsForBranches } from '@/components/commit-graph/use-branch-uncommitted-stats';
import type { GraphView } from '@/components/commit-graph/use-graph-view';
import type {
  BranchDiffStatsDTO,
  BranchUncommittedStatsDTO,
  GitRebaseReflogEventDTO,
} from '@/lib/api/git';
import { syncRunCounts } from '@/lib/git-sync-runs';

const NO_REBASE_EVENTS: GitRebaseReflogEventDTO[] = [];

type GraphCommitListRowProps = Omit<GraphCommitRowOwnProps, 'onSelect'> & {
  shared: GraphCommitRowSharedProps;
  onSelectHash: (hash: string | null) => void;
};

/** The local branches whose chips a commit row shows. */
function localBranchesOf(entry: GraphEntry): string[] {
  return entry.refs.flatMap((ref) => (ref.kind === 'local' ? [ref.name] : []));
}

/**
 * Whether a commit row shows the same thing with these props: every prop is
 * the same reference, but the stats of uncommitted lines are compared for the
 * row's own branches only. They change while an agent edits a checkout, and
 * only the row with that branch's chip shows them.
 */
export function sameCommitListRowProps(
  prev: GraphCommitListRowProps,
  next: GraphCommitListRowProps,
): boolean {
  const { branchUncommittedStats: prevStats, ...prevRest } = prev;
  const { branchUncommittedStats: nextStats, ...nextRest } = next;
  return (
    sameReferences(prevRest, nextRest) &&
    sameStatsForBranches(localBranchesOf(next.entry), prevStats, nextStats)
  );
}

/**
 * Whether two props objects hold the same keys, in the same order, with the
 * same references. The list builds every row's props in one order, so a
 * different order only means one extra render.
 */
function sameReferences<T extends object>(a: T, b: T): boolean {
  const aEntries = Object.entries(a);
  const bEntries = Object.entries(b);
  return (
    aEntries.length === bEntries.length &&
    bEntries.every(([key, value], index) => {
      const [aKey, aValue] = aEntries[index];
      return aKey === key && Object.is(aValue, value);
    })
  );
}

/**
 * One commit row, memoized on what it shows. The virtualizer re-renders the
 * list as it scrolls; rows already on screen must not
 * re-render then, or the list falls behind the scroll and shows blank space
 * until it catches up. So every prop here is a value or a reference that
 * stays the same while only the scroll position changes (no per-render
 * objects or closures).
 */
const GraphCommitListRow = memo(function GraphCommitListRow({
  shared,
  onSelectHash,
  ...own
}: GraphCommitListRowProps) {
  const row: GraphCommitRowOwnProps = {
    ...own,
    onSelect: () => onSelectHash(own.selected ? null : own.entry.hash),
  };
  return <GraphCommitRow shared={shared} row={row} />;
}, sameCommitListRowProps);

/** The parts of the graph view the list reads. */
export type GraphCommitListView = Pick<
  GraphView,
  | 'displayEntries'
  | 'layout'
  | 'rebaseCopyLinks'
  | 'rebaseEventsByHash'
  | 'forkedFromRefLabelByHash'
  | 'rebaseParentRefLabelByHash'
  | 'parentLabelByHash'
  | 'inferredUnpulled'
  | 'wipRail'
>;

/** A row's part of the "Uncommitted changes" line, by reference: rows are memoized on it. */
function wipSegmentAt(rail: GraphView['wipRail'], index: number) {
  if (!rail || index > rail.headIndex) return undefined;
  return index === rail.headIndex ? rail.into : rail.through;
}

/** The virtualized commit rows and the rebase-copy links over them. */
export function GraphCommitList({
  totalSize,
  virtualItems,
  view,
  rowProps,
  rowHeightFor,
  selectedHash,
  onSelectHash,
  githubAvatarBySha,
  avatarByEmail,
  unpushed,
  unpulled,
  branchDiffStats,
  branchUncommittedStats,
}: {
  /** The virtualizer's total height, read in its hook (see useGraphVirtualizer). */
  totalSize: number;
  virtualItems: VirtualItem[];
  view: GraphCommitListView;
  rowProps: GraphCommitRowSharedProps;
  rowHeightFor: (entry: GraphEntry) => number;
  selectedHash: string | null;
  onSelectHash: (hash: string | null) => void;
  githubAvatarBySha: ReadonlyMap<string, string>;
  avatarByEmail: Map<string, string>;
  unpushed: Set<string>;
  unpulled: Set<string>;
  /** What each branch changes against the default branch, by its tip. */
  branchDiffStats: ReadonlyMap<string, BranchDiffStatsDTO>;
  /** Uncommitted lines of each checked-out branch, beside its chip. */
  branchUncommittedStats?: ReadonlyMap<string, BranchUncommittedStatsDTO>;
}) {
  const { displayEntries, layout } = view;
  // Each run of unpushed / unpulled commits shows its size once, on its newest commit.
  const unpushedCounts = useMemo(
    () => syncRunCounts(displayEntries, unpushed),
    [displayEntries, unpushed],
  );
  const unpulledCounts = useMemo(
    () => syncRunCounts(displayEntries, new Set([...unpulled, ...view.inferredUnpulled])),
    [displayEntries, unpulled, view.inferredUnpulled],
  );
  return (
    <div
      style={{ '--graph-list-height': `${totalSize}px` }}
      // shrink-0: the scroller is a flex column, which would squeeze the list to the
      // viewport. The scroll then ended at the last rendered row and the bar jumped.
      className="relative h-[var(--graph-list-height)] w-full shrink-0"
    >
      <RebaseCopyLinksOverlay
        renderedRange={renderedRangeOf(virtualItems)}
        links={view.rebaseCopyLinks}
        entries={displayEntries}
        layoutRows={layout.rows}
        gutterWidth={rowProps.gutterWidth}
        graphViewportWidth={rowProps.graphViewportWidth}
        graphScrollLeft={rowProps.graphScrollLeft}
        rowHeightFor={rowHeightFor}
      />
      {virtualItems.map((virtualRow) => {
        const entry = displayEntries[virtualRow.index];
        return (
          <GraphCommitListRow
            key={entry.hash}
            shared={rowProps}
            onSelectHash={onSelectHash}
            entry={entry}
            graphRow={layout.rows[virtualRow.index]}
            selected={selectedHash === entry.hash}
            avatarUrl={githubAvatarBySha.get(entry.hash) ?? avatarByEmail.get(entry.authorEmail)}
            committerAvatarUrl={avatarByEmail.get(entry.committerEmail)}
            rebaseEvents={view.rebaseEventsByHash.get(entry.hash) ?? NO_REBASE_EVENTS}
            forkedFromRefLabel={
              view.forkedFromRefLabelByHash.get(entry.hash) ??
              view.rebaseParentRefLabelByHash.get(entry.hash) ??
              null
            }
            parentLabel={view.parentLabelByHash.get(entry.hash) ?? null}
            unpushed={unpushed.has(entry.hash)}
            unpulled={unpulled.has(entry.hash) || view.inferredUnpulled.has(entry.hash)}
            unpushedCount={unpushedCounts.get(entry.hash)}
            unpulledCount={unpulledCounts.get(entry.hash)}
            wipSegment={wipSegmentAt(view.wipRail, virtualRow.index)}
            transform={virtualRow.start}
            rowHeight={rowHeightFor(entry)}
            branchDiffStats={branchDiffStats.get(entry.hash)}
            branchUncommittedStats={branchUncommittedStats}
          />
        );
      })}
    </div>
  );
}
