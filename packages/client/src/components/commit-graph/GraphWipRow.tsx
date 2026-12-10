import { useTranslation } from 'react-i18next';

import { LANE_WIDTH } from '@/components/commit-graph/GraphGutter';
import { WithTooltip } from '@/components/ui/tooltip';
import type { GraphRow } from '@/lib/git-graph-lanes';
import { graphLanePastel } from '@/lib/graph-colors';
import { useUIStore } from '@/stores/ui-store';

/**
 * Synthetic top-of-graph row for the working tree's uncommitted changes
 * (GitKraken-style "WIP" node). Pinned above the scroll list and shown only when
 * the tree is dirty; clicking it jumps to the Changes tab. It has no visible
 * text: the node alone marks the pending commit (its name is the tooltip and the
 * accessible label), and the files and lines are on the chip of the branch
 * checked out here. Draws a hollow dashed
 * node in HEAD's lane with a dashed connector heading down toward the tip.
 */
export function GraphWipRow({
  firstRow,
  laneCount,
  gutterWidth,
  graphViewportWidth = gutterWidth,
  graphScrollLeft = 0,
  rowHeight,
}: {
  firstRow: GraphRow | undefined;
  laneCount: number;
  gutterWidth: number;
  graphViewportWidth?: number;
  graphScrollLeft?: number;
  rowHeight: number;
}) {
  const { t } = useTranslation();
  const setReviewSubTab = useUIStore((s) => s.setReviewSubTab);
  const lane = Math.min(firstRow?.commitLane ?? 0, Math.max(0, laneCount - 1));
  const cx = lane * LANE_WIDTH + LANE_WIDTH / 2;
  const cy = rowHeight / 2;
  const stroke = graphLanePastel(firstRow?.nodeColor ?? 0);
  const r = Math.min(LANE_WIDTH / 2, Math.max(5, Math.round(rowHeight * 0.15)));
  const label = t('graph.uncommittedChanges', 'Uncommitted changes');
  return (
    <WithTooltip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={() => setReviewSubTab('changes')}
        style={{ '--graph-wip-row-height': `${rowHeight}px` }}
        className="hover:bg-accent/50 flex h-[var(--graph-wip-row-height)] w-full shrink-0 cursor-pointer items-center gap-2 overflow-hidden pr-2 pl-3 text-left transition-colors"
        data-testid="graph-wip-row"
      >
        <div
          style={{ '--graph-wip-viewport-width': `${graphViewportWidth}px` }}
          className="w-[var(--graph-wip-viewport-width)] shrink-0 self-stretch overflow-hidden"
          data-graph-gutter=""
        >
          <div
            className="w-[var(--graph-wip-gutter-width)] [transform:translateX(var(--graph-wip-scroll-left))]"
            style={{
              '--graph-wip-gutter-width': `${gutterWidth}px`,
              '--graph-wip-scroll-left': `-${graphScrollLeft}px`,
            }}
          >
            <svg
              width={gutterWidth}
              height={rowHeight}
              className="h-[var(--graph-wip-row-height)] w-[var(--graph-wip-gutter-width)] overflow-visible"
              aria-hidden="true"
            >
              {/* Dashed connector heading down toward the HEAD commit below. */}
              <line
                x1={cx}
                y1={cy}
                x2={cx}
                y2={rowHeight}
                stroke={stroke}
                strokeWidth={1.6}
                strokeDasharray="2 2"
              />
              {/* Hollow dashed node = work not yet committed. */}
              <circle
                cx={cx}
                cy={cy}
                r={r}
                fill="hsl(var(--background))"
                stroke={stroke}
                strokeWidth={1.6}
                strokeDasharray="2 2"
              />
            </svg>
          </div>
        </div>
      </button>
    </WithTooltip>
  );
}
