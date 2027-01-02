import { type FontSize, ROOT_FONT_SIZE_PX, useSettingsStore } from '@/stores/settings-store';

/** Horizontal geometry of the History graph in px, at one font size setting. */
export interface GraphMetrics {
  /** Radius of every commit node (the author's avatar). */
  nodeRadius: number;
  /** Wide enough for a node and its ring without touching the next lane's rail. */
  laneWidth: number;
  /** Where the lanes start in a row: its `pl-3`. */
  gutterLeft: number;
  /** From the lanes' right edge to the chips: the row's `gap-2` plus the info's `pl-1`. */
  gutterToChip: number;
}

/** The node and the lane at the default setting; they grow with the text. */
const DEFAULT_NODE_RADIUS = 6;
const DEFAULT_LANE_WIDTH = 16;

function graphMetrics(fontSize: FontSize): GraphMetrics {
  const rem = ROOT_FONT_SIZE_PX[fontSize];
  const scale = rem / ROOT_FONT_SIZE_PX.default;
  return {
    nodeRadius: Math.round(DEFAULT_NODE_RADIUS * scale),
    laneWidth: Math.round(DEFAULT_LANE_WIDTH * scale),
    gutterLeft: 0.75 * rem,
    gutterToChip: 0.75 * rem,
  };
}

/** One object per setting, so memoized rows keep the same reference. */
export const GRAPH_METRICS: Record<FontSize, GraphMetrics> = {
  small: graphMetrics('small'),
  default: graphMetrics('default'),
  large: graphMetrics('large'),
  'extra-large': graphMetrics('extra-large'),
};

/**
 * The graph draws its lines with px arithmetic over a layout made of rem
 * spacing. Take every measure from here: a fixed px one drifts from the layout
 * at another font size, and the lines no longer meet the nodes and the chips.
 */
export function useGraphMetrics(): GraphMetrics {
  return useSettingsStore((s) => GRAPH_METRICS[s.fontSize]);
}
