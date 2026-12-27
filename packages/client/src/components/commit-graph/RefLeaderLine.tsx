import { BRANCH_HIGHLIGHT_TEXT_CLASSES } from '@/components/BranchBadge';
import { GRAPH_NODE_RADIUS, LANE_WIDTH } from '@/components/commit-graph/GraphGutter';
import {
  GRAPH_REF_CHIP_GAP_PX,
  GRAPH_REF_CHIP_HEIGHT_PX,
  THREAD_BRANCH_MARKER_GAP_PX,
  THREAD_BRANCH_MARKER_WIDTH_PX,
  isThreadBranchRef,
} from '@/components/commit-graph/GraphRefChips';
import { graphRefLeaderLineXRange } from '@/lib/commit-graph-layout';
import type { GraphRow } from '@/lib/git-graph-lanes';
import { branchColor } from '@/lib/graph-colors';
import type { FoldedRef } from '@/lib/graph-refs';
import { cn } from '@/lib/utils';

/** Gap between the gutter's right edge and the chips: gap-2 (8) + the info's pl-1 (4). */
const GUTTER_TO_CHIP_PX = 12;
const ELBOW_RADIUS_PX = 3;

/**
 * Straight horizontal line from a commit node to its branch/tag chip, so it's
 * unambiguous which node the powerline belongs to. Null for a row without refs
 * and when the node is scrolled out of the gutter viewport.
 *
 * The line ends at the first chip. When the open thread's branch is a later chip
 * of the same commit, an elbow drops from the line to its
 * arrowhead, which would otherwise float with no shaft.
 * The shaft and the elbow take the arrowhead's color: the highlighted chip's fill.
 */
export function RefLeaderLine({
  graphRow,
  refs,
  threadBranch,
  graphScrollLeft,
  graphViewportWidth,
  y,
  color,
}: {
  graphRow: GraphRow | undefined;
  /** The commit's refs, in the order of their stacked chips. */
  refs: FoldedRef[];
  threadBranch: string | null;
  graphScrollLeft: number;
  graphViewportWidth: number;
  y: number;
  color: string;
}) {
  if (!graphRow || refs.length === 0) return null;
  // The open thread's branch is on this leader line: draw it thicker.
  const threadRefIndex = refs.findIndex((ref) => isThreadBranchRef(ref, threadBranch));
  const emphasized = threadRefIndex === 0;
  // px geometry from the row's padding-box origin (absolute inset-0).
  // Horizontal: pl-3 (12) + gutter + the gap to the chips.
  const avatarR = GRAPH_NODE_RADIUS;
  const nodeX = 12 + graphRow.commitLane * LANE_WIDTH + LANE_WIDTH / 2 - graphScrollLeft;
  const chipLeftX = 12 + graphViewportWidth + GUTTER_TO_CHIP_PX;
  const leaderLine = graphRefLeaderLineXRange({
    nodeX,
    avatarR,
    graphViewportWidth,
    chipLeftX,
  });
  if (!leaderLine) return null;
  // With the thread's arrowhead in front of the chip, the line stops 1px inside
  // the head's base, so the head is the tip instead of the line running through it.
  const arrowBaseX =
    leaderLine.x2 - THREAD_BRANCH_MARKER_GAP_PX - THREAD_BRANCH_MARKER_WIDTH_PX + 1;
  const x2 = emphasized ? arrowBaseX : leaderLine.x2;
  if (x2 <= leaderLine.x1) return null;
  const elbowX = chipLeftX - GUTTER_TO_CHIP_PX;
  const threadChipY = y + threadRefIndex * (GRAPH_REF_CHIP_HEIGHT_PX + GRAPH_REF_CHIP_GAP_PX);
  return (
    <svg
      className={cn(
        'pointer-events-none absolute inset-0 overflow-visible',
        BRANCH_HIGHLIGHT_TEXT_CLASSES,
      )}
      style={{ '--branch-color': threadBranch ? branchColor(threadBranch) : undefined }}
      aria-hidden="true"
    >
      <line
        x1={leaderLine.x1}
        y1={y}
        x2={x2}
        y2={y}
        stroke={emphasized ? 'currentColor' : color}
        strokeWidth={emphasized ? 3 : 1.6}
        strokeLinecap={emphasized ? 'butt' : 'round'}
      />
      {threadRefIndex > 0 && (
        <path
          d={`M${elbowX} ${y} V${threadChipY - ELBOW_RADIUS_PX} Q${elbowX} ${threadChipY} ${elbowX + ELBOW_RADIUS_PX} ${threadChipY} H${arrowBaseX}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          data-testid="graph-thread-branch-elbow"
        />
      )}
    </svg>
  );
}
