import { memo, useId } from 'react';

import type { GraphRow } from '@/lib/git-graph-lanes';
import { graphLanePastel } from '@/lib/graph-colors';

// Wide enough that an avatar node sits inside a single lane without colliding
// with neighbouring rails.
export const LANE_WIDTH = 16;
/**
 * Radius of every commit node. Fixed (not derived from the row height) so rows
 * that are taller because they carry branch/tag chips keep the same node size
 * as every other row, and the node column stays aligned.
 */
export const GRAPH_NODE_RADIUS = 6;
const STROKE_WIDTH = 1.6;

interface Props {
  row: GraphRow;
  /** Number of lanes to reserve width for (max across the whole graph). */
  laneCount: number;
  /** Pixel height of the row band the gutter is drawn into. */
  height: number;
  /** Author avatar shown GitKraken-style as the node itself. */
  avatarUrl?: string;
  /** Author name — used to render initials in the node when no avatar is available. */
  authorName?: string;
  /**
   * The committer differs from the author → the node's ring is drawn dashed.
   * Same radius and center as any other node, so the column stays aligned; the
   * committer's identity is shown in the node tooltip.
   */
  distinctCommitter?: boolean;
  /**
   * The "Uncommitted changes" (WIP) node is shown above the list and this row is
   * at or above HEAD: draw the row's HEAD-rail segments (`wip`) dashed. Without
   * them (HEAD not in the window), a dashed stub runs from the node to the top.
   */
  connectUp?: boolean;
  /**
   * Vertical position of the node within the row band, as a fraction (0 = top,
   * 0.5 = center, 1 = bottom). Defaults to 0.5. Rows carrying a branch/tag
   * powerline raise the node to the chip's level so its leader line is a straight
   * horizontal. Rail joints that meet the node (segments with `y = 0.5`) follow.
   */
  nodeYFrac?: number;
  /**
   * The commit a focused branch starts from, on the base whose history is
   * hidden: a hollow ring with no avatar, where the branch's line ends.
   */
  boundary?: boolean;
}

const laneX = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;

/** First + last initial (e.g. "Argenis Leon" → "AL"), uppercased. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

type GraphSegment = GraphRow['segments'][number];

/**
 * One rail segment of a row: a straight line inside a lane, or an orthogonal
 * turn between a row edge and the node.
 */
function GutterSegment({
  segment: s,
  segY,
}: {
  segment: GraphSegment;
  /** Maps a segment's fractional Y onto the row band. */
  segY: (frac: number) => number;
}) {
  const dash = s.wip ? '2 2' : undefined;
  const x1 = laneX(s.fromLane);
  const y1 = segY(s.fromY);
  const x2 = laneX(s.toLane);
  const y2 = segY(s.toY);
  const color = graphLanePastel(s.color);
  if (x1 === x2) {
    return (
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke={color}
        strokeWidth={STROKE_WIDTH}
        strokeDasharray={dash}
      />
    );
  }
  // Orthogonal routing (GitKraken-style): every cross-lane segment has one
  // endpoint at the node center (y = 0.5·h) and the other on a row edge
  // (y = 0 top, or y = h bottom). Draw it as a vertical run inside the edge
  // lane, a rounded quarter-turn at the node's Y, then a horizontal run into
  // the node — so rails stay strictly vertical/horizontal with rounded joints
  // instead of diagonal S-curves.
  // [xn, yn]: node side (the lane center we curve into, y = 0.5·h).
  // [xe, ye]: edge side (the vertical run lives here; row top or bottom).
  const [xn, yn, xe, ye] = s.fromY === 0.5 ? [x1, y1, x2, y2] : [x2, y2, x1, y1];
  const r = Math.min(LANE_WIDTH / 2, Math.abs(yn - ye), Math.abs(xn - xe));
  const dx = Math.sign(xn - xe);
  const dy = Math.sign(yn - ye);
  return (
    <path
      d={`M ${xe} ${ye} L ${xe} ${yn - dy * r} Q ${xe} ${yn} ${xe + dx * r} ${yn} L ${xn} ${yn}`}
      fill="none"
      stroke={color}
      strokeWidth={STROKE_WIDTH}
      strokeDasharray={dash}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

interface GutterNodeProps {
  x: number;
  y: number;
  color: string;
  /** Id of the avatar's clip path, unique per gutter. */
  clipId: string;
  avatarUrl: string | undefined;
  /** Shown when there is no avatar; empty draws a plain dot. */
  initials: string;
  /** Dash pattern of the ring (a distinct committer), or none. */
  ringDash: string | undefined;
  boundary: boolean;
}

/** The colored ring tying a node to its lane. */
function GutterNodeRing({
  x,
  y,
  color,
  ringDash,
}: Pick<GutterNodeProps, 'x' | 'y' | 'color' | 'ringDash'>) {
  return (
    <circle
      cx={x}
      cy={y}
      r={GRAPH_NODE_RADIUS}
      fill="none"
      stroke={color}
      strokeWidth={STROKE_WIDTH}
      strokeDasharray={ringDash}
    />
  );
}

/**
 * The commit's node: a hollow dashed ring for a focus boundary, else the
 * author's avatar, else their initials, else a plain dot.
 */
function GutterNode({
  x,
  y,
  color,
  clipId,
  avatarUrl,
  initials,
  ringDash,
  boundary,
}: GutterNodeProps) {
  const avatarR = GRAPH_NODE_RADIUS;
  if (boundary) {
    return (
      <circle
        cx={x}
        cy={y}
        r={avatarR}
        fill="hsl(var(--background))"
        stroke={color}
        strokeWidth={STROKE_WIDTH}
        strokeDasharray="2 2"
        data-testid="graph-node-boundary"
      />
    );
  }
  if (avatarUrl) {
    return (
      <g>
        <defs>
          <clipPath id={clipId}>
            <circle cx={x} cy={y} r={avatarR} />
          </clipPath>
        </defs>
        {/* Backing disc so a transparent avatar still reads as a node. */}
        <circle cx={x} cy={y} r={avatarR} fill="hsl(var(--background))" />
        <image
          href={avatarUrl}
          x={x - avatarR}
          y={y - avatarR}
          width={avatarR * 2}
          height={avatarR * 2}
          clipPath={`url(#${clipId})`}
          preserveAspectRatio="xMidYMid slice"
        />
        {/* Colored ring tying the node to its lane. */}
        <GutterNodeRing x={x} y={y} color={color} ringDash={ringDash} />
      </g>
    );
  }
  if (initials) {
    // No GitHub avatar → GitKraken-style initials disc tinted with the lane color.
    return (
      <g>
        {/* Solid backing disc so the lane line behind doesn't show through
            the translucent tint (matches the avatar's backing disc). */}
        <circle cx={x} cy={y} r={avatarR} fill="hsl(var(--background))" />
        <circle cx={x} cy={y} r={avatarR} fill={color} fillOpacity={0.22} />
        <GutterNodeRing x={x} y={y} color={color} ringDash={ringDash} />
        <text
          x={x}
          y={y}
          textAnchor="middle"
          dominantBaseline="central"
          className="font-sans"
          fontSize={avatarR + 1}
          fontWeight={600}
          fill={color}
        >
          {initials}
        </text>
      </g>
    );
  }
  // Plain dot is half the avatar size.
  const dotR = Math.max(3, Math.round(avatarR / 2));
  return (
    <circle cx={x} cy={y} r={dotR} fill={color} stroke="hsl(var(--background))" strokeWidth={1} />
  );
}

/**
 * SVG gutter for a single commit row. Drawn per-row (not as one global SVG) so
 * it composes with the virtualized list — only mounted rows render. Segments
 * carry fractional Y (0 top, 0.5 node center, 1 bottom) which we map onto the
 * row band height.
 */
export const GraphGutter = memo(function GraphGutter({
  row,
  laneCount,
  height,
  avatarUrl,
  authorName,
  distinctCommitter,
  connectUp,
  nodeYFrac = 0.5,
  boundary = false,
}: Props) {
  const width = laneCount * LANE_WIDTH;
  const nodeY = nodeYFrac * height;
  // Rail joints meeting the node carry fractional Y of exactly 0.5; remap those
  // onto the (possibly raised) node center so segments still land on the node.
  const segY = (frac: number) => (frac === 0.5 ? nodeY : frac * height);
  const clipId = useId();
  const nodeX = laneX(row.commitLane);
  const nodeColor = graphLanePastel(row.nodeColor);
  // The HEAD rail above HEAD exists only to connect the WIP node.
  const segments = row.segments.map((s, i) =>
    s.wip && !connectUp ? null : <GutterSegment key={i} segment={s} segY={segY} />,
  );
  // Dashed stub up to the WIP node above, when the layout has no HEAD rail.
  const wipStub = connectUp && !row.segments.some(isWipSegment);

  return (
    <svg
      width={width}
      height={height}
      // `overflow-visible` so the node avatar (which sits centered half a lane
      // from the left edge) isn't clipped by the SVG bounds when it's on lane 0.
      className="h-[var(--graph-gutter-svg-height)] w-[var(--graph-gutter-svg-width)] shrink-0 overflow-visible"
      style={{
        '--graph-gutter-svg-width': `${width}px`,
        '--graph-gutter-svg-height': `${height}px`,
      }}
      aria-hidden="true"
    >
      {segments}
      {wipStub && (
        <line
          x1={nodeX}
          y1={0}
          x2={nodeX}
          y2={nodeY}
          stroke={nodeColor}
          strokeWidth={STROKE_WIDTH}
          strokeDasharray="2 2"
        />
      )}
      <GutterNode
        x={nodeX}
        y={nodeY}
        color={nodeColor}
        clipId={clipId}
        avatarUrl={avatarUrl}
        initials={avatarUrl ? '' : initialsOf(authorName ?? '')}
        ringDash={distinctCommitter ? '2 1.5' : undefined}
        boundary={boundary}
      />
    </svg>
  );
});

function isWipSegment(segment: GraphSegment): boolean {
  return !!segment.wip;
}
