import { GRAPH_NODE_RADIUS, LANE_WIDTH } from '@/components/commit-graph/GraphGutter';
import {
  THREAD_BRANCH_MARKER_GAP_PX,
  THREAD_BRANCH_MARKER_WIDTH_PX,
  isThreadBranchRef,
} from '@/components/commit-graph/GraphRefChips';
import { graphRefLeaderLineXRange } from '@/lib/commit-graph-layout';
import type { GraphRow } from '@/lib/git-graph-lanes';
import type { FoldedRef } from '@/lib/graph-refs';

/**
 * Straight horizontal line from a commit node to its branch/tag chip, so it's
 * unambiguous which node the powerline belongs to. Null for a row without refs
 * and when the node is scrolled out of the gutter viewport.
 */
export function RefLeaderLine({
  graphRow,
  firstRef,
  threadBranch,
  graphScrollLeft,
  graphViewportWidth,
  y,
  color,
}: {
  graphRow: GraphRow | undefined;
  /** The ref whose chip the line ends at. */
  firstRef: FoldedRef | undefined;
  threadBranch: string | null;
  graphScrollLeft: number;
  graphViewportWidth: number;
  y: number;
  color: string;
}) {
  if (!graphRow || !firstRef) return null;
  // The open thread's branch is on this leader line: draw it thicker.
  const emphasized = isThreadBranchRef(firstRef, threadBranch);
  // px geometry from the row's padding-box origin (absolute inset-0).
  // Horizontal: pl-3 (12) + gutter + gap-2 (8) + info pl-1 (4).
  const avatarR = GRAPH_NODE_RADIUS;
  const nodeX = 12 + graphRow.commitLane * LANE_WIDTH + LANE_WIDTH / 2 - graphScrollLeft;
  const chipLeftX = 12 + graphViewportWidth + 8 + 4;
  const leaderLine = graphRefLeaderLineXRange({
    nodeX,
    avatarR,
    graphViewportWidth,
    chipLeftX,
  });
  if (!leaderLine) return null;
  // With the thread's arrowhead in front of the chip, the line stops 1px inside
  // the head's base, so the head is the tip instead of the line running through it.
  const x2 = emphasized
    ? leaderLine.x2 - THREAD_BRANCH_MARKER_GAP_PX - THREAD_BRANCH_MARKER_WIDTH_PX + 1
    : leaderLine.x2;
  if (x2 <= leaderLine.x1) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 overflow-visible" aria-hidden="true">
      <line
        x1={leaderLine.x1}
        y1={y}
        x2={x2}
        y2={y}
        stroke={color}
        strokeWidth={emphasized ? 3 : 1.6}
        strokeLinecap={emphasized ? 'butt' : 'round'}
      />
    </svg>
  );
}
