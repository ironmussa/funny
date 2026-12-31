import { BRANCH_HIGHLIGHT_TEXT_CLASSES } from '@/components/BranchBadge';
import { graphNodeX } from '@/components/commit-graph/graph-entry';
import {
  GRAPH_REF_CHIP_GAP_PX,
  THREAD_BRANCH_MARKER_GAP_PX,
  THREAD_BRANCH_MARKER_WIDTH_PX,
  isThreadBranchRef,
} from '@/components/commit-graph/GraphRefChips';
import { useChipHeight } from '@/hooks/use-chip-height';
import { type GraphMetrics, useGraphMetrics } from '@/hooks/use-graph-metrics';
import { graphRefLeaderLineXRange } from '@/lib/commit-graph-layout';
import type { GraphRow } from '@/lib/git-graph-lanes';
import type { FoldedRef } from '@/lib/graph-refs';
import { cn } from '@/lib/utils';

const ELBOW_MAX_RADIUS_PX = 3;
const LANE_LINE_WIDTH = 1.6;

interface RefLineProps {
  graphRow: GraphRow | undefined;
  /** The commit's refs, in the order of their stacked chips. */
  refs: FoldedRef[];
  threadBranch: string | null;
  graphScrollLeft: number;
  graphViewportWidth: number;
  /** Center of the node and of the first chip, from the row's top. */
  y: number;
}

/**
 * Horizontal extent of a row's leader line, in px from the row's padding-box
 * origin. Null for a row without refs and when the node is scrolled out of the
 * gutter viewport.
 */
function leaderLineOf(
  { graphRow, refs, graphScrollLeft, graphViewportWidth }: Omit<RefLineProps, 'y'>,
  metrics: GraphMetrics,
) {
  if (!graphRow || refs.length === 0) return null;
  const { gutterLeft, gutterToChip, nodeRadius } = metrics;
  return graphRefLeaderLineXRange({
    gutterLeft,
    nodeX: graphNodeX(graphRow.commitLane, metrics) - graphScrollLeft,
    avatarR: nodeRadius,
    graphViewportWidth,
    chipLeftX: gutterLeft + graphViewportWidth + gutterToChip,
  });
}

/**
 * Straight horizontal line from a commit node to its first branch/tag chip, so
 * it's unambiguous which node the powerline belongs to. When that chip is the
 * open thread's branch, `ThreadBranchLine` draws the line instead.
 */
export function RefLeaderLine({ color, y, ...row }: RefLineProps & { color: string }) {
  const leaderLine = leaderLineOf(row, useGraphMetrics());
  if (!leaderLine || isThreadBranchRef(row.refs[0], row.threadBranch)) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden="true">
      <line
        x1={leaderLine.x1}
        y1={y}
        x2={leaderLine.x2}
        y2={y}
        stroke={color}
        strokeWidth={LANE_LINE_WIDTH}
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * The shaft of the open thread's arrowhead, in the arrowhead's color: a thick
 * line from the node to the first chip, or, when the thread's branch is a later
 * chip of the commit, an elbow that drops from the leader line.
 *
 * It goes over every other line of the graph, and starts at the node's ring. Rows are isolated and the rebase
 * links are painted over them, so render it beside the row, not inside.
 */
export function ThreadBranchLine({
  rowTop,
  rowHeight,
  y,
  ...row
}: RefLineProps & { rowTop: number; rowHeight: number }) {
  const chipHeight = useChipHeight();
  const metrics = useGraphMetrics();
  const leaderLine = leaderLineOf(row, metrics);
  const chipIndex = row.refs.findIndex((ref) => isThreadBranchRef(ref, row.threadBranch));
  if (!leaderLine || chipIndex < 0) return null;
  // Stop 1px inside the arrowhead's base, so the head is the tip instead of the
  // line running through it.
  const arrowBaseX =
    leaderLine.x2 - THREAD_BRANCH_MARKER_GAP_PX - THREAD_BRANCH_MARKER_WIDTH_PX + 1;
  if (chipIndex === 0 && arrowBaseX <= leaderLine.x1) return null;
  const elbowX = leaderLine.x2 - metrics.gutterToChip;
  const elbowRadius = Math.min(ELBOW_MAX_RADIUS_PX, arrowBaseX - elbowX);
  // Start at the leader line's upper edge, so the elbow covers its whole width,
  // or under the node when the lanes are scrolled and it sits there: no line
  // goes over an avatar.
  const elbowTop = leaderLine.x1 > elbowX ? y + metrics.nodeRadius : y - LANE_LINE_WIDTH / 2;
  const chipY = y + chipIndex * (chipHeight + GRAPH_REF_CHIP_GAP_PX);
  return (
    <div
      // z-20: the level of RebaseCopyLinksOverlay, which comes earlier in the list.
      className="pointer-events-none absolute top-0 left-0 z-20 h-[var(--graph-row-height)] w-full [transform:translateY(var(--graph-row-top))] overflow-hidden"
      style={{ '--graph-row-height': `${rowHeight}px`, '--graph-row-top': `${rowTop}px` }}
      data-testid="graph-thread-branch-line"
    >
      <svg
        className={cn('absolute inset-0 overflow-visible', BRANCH_HIGHLIGHT_TEXT_CLASSES)}
        aria-hidden="true"
      >
        {chipIndex === 0 ? (
          <line
            x1={leaderLine.x1}
            y1={y}
            x2={arrowBaseX}
            y2={y}
            stroke="currentColor"
            strokeWidth={3}
          />
        ) : (
          <path
            d={`M${elbowX} ${elbowTop} V${chipY - elbowRadius} Q${elbowX} ${chipY} ${elbowX + elbowRadius} ${chipY} H${arrowBaseX}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            data-testid="graph-thread-branch-elbow"
          />
        )}
      </svg>
    </div>
  );
}
