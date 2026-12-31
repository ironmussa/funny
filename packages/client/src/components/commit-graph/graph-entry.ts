import { GRAPH_REF_CHIP_GAP_PX, isThreadBranchRef } from '@/components/commit-graph/GraphRefChips';
import type { GraphMetrics } from '@/hooks/use-graph-metrics';
import type { GraphRefDTO } from '@/lib/api/git';
import { foldGraphRefs } from '@/lib/graph-refs';

/** One commit of the branch graph, as the graph-log endpoint returns it. */
export interface GraphEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  authoredAt: number;
  committer: string;
  committerEmail: string;
  committedAt: string;
  message: string;
  body: string;
  parentHashes: string[];
  refs: GraphRefDTO[];
  /** Checked-out branch, set only on the commit HEAD points at (else null). */
  headBranch: string | null;
  /**
   * A commit of the hidden base that a focused branch starts from (or merged
   * in): the end of the branch's line, shown dimmed with a hollow node.
   */
  boundary?: boolean;
  /** Set when GitHub made this commit by squash-merging a pull request. */
  squash?: {
    pullRequest: number;
    /** The subject without its `(#N)` suffix. */
    title: string;
    /** Subjects of the squashed commits; empty for a one-commit pull request. */
    commits: string[];
  };
}

export function hasDistinctCommitterIdentity(entry: GraphEntry): boolean {
  return (
    !!entry.committer &&
    (entry.committer !== entry.author ||
      (!!entry.committerEmail && entry.committerEmail !== entry.authorEmail))
  );
}

export const PAGE_SIZE = 80;
/** The most commits the runner answers in one page (`parseLogPagingFrom`). */
export const MAX_PAGE_SIZE = 200;
// The title/meta text is rendered with the SAME Tailwind classes as the History
// list (`text-xs` + `text-2xs`) so the font is identical across every
// Review-pane tab. This px value is only used to *estimate* row heights for
// the virtualizer — `text-xs` resolves to ~10.5px at the app's 14px rem base.
// Ref chip lines use the chips' height at the font size setting (`chipHeight`,
// from `useChipHeight`), which the chips render at.
export const TITLE_PX = 10.5;
export const PARENT_BRANCH_LABEL_MAX_CHARS = 40;
// Upper bound on how many commits the active-filter background pager will pull
// in, so filtering a huge repo can't page the entire history into memory.
export const FILTER_MAX_SCAN = 2000;
// Past FILTER_MAX_SCAN a filtered list pages only while its end is in view. A few
// matches never fill the view, so that has an upper bound too.
const FILTER_MAX_SCAN_IN_VIEW = 20_000;

/**
 * Whether the graph asks for older commits when the end of its list comes into view.
 * A filtered one does so only once the background pager is done (`FILTER_MAX_SCAN`).
 */
export function pagesAtListEnd(isFiltering: boolean, loadedCount: number): boolean {
  if (!isFiltering) return true;
  return loadedCount >= FILTER_MAX_SCAN && loadedCount < FILTER_MAX_SCAN_IN_VIEW;
}

// Variable row heights: the title sits on one line, so ref-less rows are a
// single tight line; each branch/tag chip gets its own line above. Computed
// from the font sizes — no magic numbers — so ref-less rows (the majority) stay
// compact instead of padding to a fixed max. Typography is fixed so the font is
// identical across every Review-pane tab (see TITLE_PX).
const GRAPH_BASE_ROW_H = Math.round(TITLE_PX * 1.5) + 6;
// Rows with ref chips get an extra line for the powerline plus a little more
// breathing room so the chips don't crowd the commit title below them.
export function graphRefsRowHeight(chipHeight: number): number {
  return GRAPH_BASE_ROW_H + chipHeight + 6;
}

/** Height of one commit row: one line, plus one per branch/tag chip. */
export function graphRowHeight(
  entry: Pick<GraphEntry, 'refs' | 'headBranch'>,
  chipHeight: number,
): number {
  const count = foldGraphRefs(entry.refs, entry.headBranch).length;
  return count > 0
    ? graphRefsRowHeight(chipHeight) + (count - 1) * (chipHeight + GRAPH_REF_CHIP_GAP_PX)
    : GRAPH_BASE_ROW_H;
}

export function graphNodeX(lane: number, { gutterLeft, laneWidth }: GraphMetrics): number {
  return gutterLeft + lane * laneWidth + laneWidth / 2;
}

/** Where a rebase link meets a node: just outside its ring, never over the avatar. */
export function rebaseLinkNodeEdgeX(lane: number, metrics: GraphMetrics): number {
  return graphNodeX(lane, metrics) + metrics.nodeRadius + 2;
}

/** Index of the row whose chips include the local branch `branch`, or -1. */
export function findThreadBranchRowIndex(
  entries: readonly Pick<GraphEntry, 'refs' | 'headBranch'>[],
  branch: string | null,
): number {
  if (!branch) return -1;
  return entries.findIndex((entry) =>
    foldGraphRefs(entry.refs, entry.headBranch).some((ref) => isThreadBranchRef(ref, branch)),
  );
}

function refsContentHeight(
  entry: Pick<GraphEntry, 'refs' | 'headBranch'>,
  chipHeight: number,
): number {
  const titleLineH = Math.round(TITLE_PX * 1.5);
  const count = foldGraphRefs(entry.refs, entry.headBranch).length;
  return count * chipHeight + (count - 1) * GRAPH_REF_CHIP_GAP_PX + 6 + titleLineH;
}

export function nodeYForRow(
  entry: Pick<GraphEntry, 'refs' | 'headBranch'>,
  rowHeight: number,
  chipHeight: number,
): number {
  if (entry.refs.length === 0) return rowHeight / 2;
  return (rowHeight - refsContentHeight(entry, chipHeight)) / 2 + chipHeight / 2;
}

/**
 * Center Y of the commit title line. In a row with branch/tag chips the title
 * sits under the chips, so it is below the row's middle.
 */
export function titleYForRow(
  entry: Pick<GraphEntry, 'refs' | 'headBranch'>,
  rowHeight: number,
  chipHeight: number,
): number {
  if (entry.refs.length === 0) return rowHeight / 2;
  const titleLineH = Math.round(TITLE_PX * 1.5);
  return (rowHeight + refsContentHeight(entry, chipHeight)) / 2 - titleLineH / 2;
}
