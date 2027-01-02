import { useId } from 'react';

import {
  type GraphEntry,
  graphNodeX,
  nodeYForRow,
  rebaseLinkNodeEdgeX,
} from '@/components/commit-graph/graph-entry';
import { useChipHeight } from '@/hooks/use-chip-height';
import { type GraphMetrics, useGraphMetrics } from '@/hooks/use-graph-metrics';
import {
  type RebaseRail,
  type RebaseRailNode,
  roundedRebaseCopyLinkPath,
} from '@/lib/rebase-link-path';

export interface RowRange {
  start: number;
  end: number;
}

/** First and last row index the virtualizer rendered, or null before it has rendered any. */
export function renderedRangeOf(virtualItems: ReadonlyArray<{ index: number }>): RowRange | null {
  if (virtualItems.length === 0) return null;
  return { start: virtualItems[0].index, end: virtualItems[virtualItems.length - 1].index };
}

interface NodeLayout {
  /** The center of each row's node, by row index. */
  nodeYs: number[];
  /** The height of the whole list. */
  totalHeight: number;
}

function layoutNodeYs(
  entries: GraphEntry[],
  rowHeightFor: (entry: GraphEntry) => number,
  chipHeight: number,
): NodeLayout {
  let totalHeight = 0;
  const nodeYs = entries.map((entry) => {
    const height = rowHeightFor(entry);
    const y = totalHeight + nodeYForRow(entry, height, chipHeight);
    totalHeight += height;
    return y;
  });
  return { nodeYs, totalHeight };
}

/** One rebase: a dashed rail with a branch to each commit, and an arrowhead on each copy. */
function RebaseRailLines({
  rail: { railLane, nodes },
  nodeYs,
  range,
  arrow,
  metrics,
}: {
  rail: RebaseRail;
  nodeYs: number[];
  range: RowRange;
  /** The arrowhead marker, as an SVG `url(#…)`. */
  arrow: string;
  metrics: GraphMetrics;
}) {
  const railX = graphNodeX(railLane, metrics);
  const top = nodes[0];
  const bottom = nodes[nodes.length - 1];
  const markerOf = (node: RebaseRailNode) => (node.isCopy ? arrow : undefined);
  const inner = nodes
    .slice(1, -1)
    .filter((node) => node.index >= range.start && node.index <= range.end);
  // Lines start at the nodes, so the dashes of two rebases of one commit coincide.
  return (
    <g
      fill="none"
      stroke="var(--terminal-yellow)"
      strokeWidth={1.4}
      strokeDasharray="3 3"
      strokeLinejoin="round"
      data-testid="graph-rebase-rail"
    >
      <path
        d={roundedRebaseCopyLinkPath({
          sourceX: rebaseLinkNodeEdgeX(bottom.lane, metrics),
          sourceY: nodeYs[bottom.index],
          targetX: rebaseLinkNodeEdgeX(top.lane, metrics),
          targetY: nodeYs[top.index],
          railX,
        })}
        markerStart={markerOf(bottom)}
        markerEnd={markerOf(top)}
      />
      {inner.map((node) => (
        <path
          key={node.hash}
          d={`M ${rebaseLinkNodeEdgeX(node.lane, metrics)} ${nodeYs[node.index]} H ${railX}`}
          markerStart={markerOf(node)}
        />
      ))}
    </g>
  );
}

export function RebaseCopyLinksOverlay({
  renderedRange,
  rails,
  entries,
  gutterWidth,
  graphViewportWidth,
  graphScrollLeft,
  rowHeightFor,
}: {
  /**
   * Indices of the rows the virtualizer has rendered, or null before it has
   * measured the scroll element (first mount, or the tab was hidden). The
   * links are laid out for the whole list, so without this gate they would
   * paint on an otherwise empty list until the rows arrive a frame later.
   */
  renderedRange: RowRange | null;
  rails: RebaseRail[];
  entries: GraphEntry[];
  gutterWidth: number;
  graphViewportWidth: number;
  graphScrollLeft: number;
  rowHeightFor: (entry: GraphEntry) => number;
}) {
  const markerId = useId();
  const chipHeight = useChipHeight();
  const metrics = useGraphMetrics();
  if (!renderedRange) return null;

  const visibleRails = rails.filter(
    ({ nodes }) =>
      nodes[0].index <= renderedRange.end && nodes[nodes.length - 1].index >= renderedRange.start,
  );
  if (visibleRails.length === 0) return null;

  const { nodeYs, totalHeight } = layoutNodeYs(entries, rowHeightFor, chipHeight);
  const width = gutterWidth + metrics.gutterLeft;

  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-20 h-[var(--rebase-links-height)] w-[var(--rebase-links-viewport-width)] overflow-hidden"
      style={{
        '--rebase-links-viewport-width': `${metrics.gutterLeft + graphViewportWidth}px`,
        '--rebase-links-height': `${totalHeight}px`,
      }}
      data-testid="graph-rebase-copy-links"
    >
      <svg
        className="h-[var(--rebase-links-height)] w-[var(--rebase-links-svg-width)] [transform:translateX(var(--rebase-links-scroll-left))] overflow-visible"
        style={{
          '--rebase-links-svg-width': `${width}px`,
          '--rebase-links-scroll-left': `-${graphScrollLeft}px`,
        }}
        width={width}
        height={totalHeight}
        aria-hidden="true"
      >
        <defs>
          <marker
            id={markerId}
            markerWidth="5"
            markerHeight="6"
            refX="5"
            refY="3"
            orient="auto-start-reverse"
            markerUnits="userSpaceOnUse"
          >
            <path d="M 0 0 L 5 3 L 0 6 z" stroke="none" fill="var(--terminal-yellow)" />
          </marker>
        </defs>
        {visibleRails.map((rail) => (
          <RebaseRailLines
            key={rail.key}
            rail={rail}
            nodeYs={nodeYs}
            range={renderedRange}
            metrics={metrics}
            arrow={`url(#${markerId})`}
          />
        ))}
      </svg>
    </div>
  );
}
