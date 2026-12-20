import type {
  CodeTourCodeRef,
  CodeTourFlowDiagram,
  CodeTourFlowEdge,
  CodeTourFlowNode,
  CodeTourNodeKind,
} from '@funny/shared/contracts/code-tour';
import { formatCodeRef } from '@funny/shared/contracts/code-tour';
import { ExternalLink, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface InteractiveFlowDiagramProps {
  diagram: CodeTourFlowDiagram;
  selectedPath?: string | null;
  onSelectRef?: (ref: CodeTourCodeRef) => void;
  className?: string;
}

interface PositionedNode {
  node: CodeTourFlowNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

const NODE_W = 196;
const NODE_H = 62;
const GAP_X = 68;
const GAP_Y = 36;
const PAD = 28;

function buildAdjacency(nodes: CodeTourFlowNode[], edges: CodeTourFlowEdge[]) {
  const inDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const outgoing = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  return { inDegree, outgoing };
}

function relaxOutgoing(
  cur: string,
  outgoing: Map<string, string[]>,
  layer: Map<string, number>,
  visits: Map<string, number>,
  maxNodes: number,
  queue: string[],
) {
  const nextLayer = (layer.get(cur) ?? 0) + 1;
  for (const next of outgoing.get(cur) ?? []) {
    const count = (visits.get(next) ?? 0) + 1;
    if (count > maxNodes) continue;
    visits.set(next, count);
    if (nextLayer > (layer.get(next) ?? -1)) {
      layer.set(next, nextLayer);
      queue.push(next);
    }
  }
}

function assignLayers(nodes: CodeTourFlowNode[], edges: CodeTourFlowEdge[]) {
  const { inDegree, outgoing } = buildAdjacency(nodes, edges);
  const layer = new Map<string, number>();
  const queue = nodes.flatMap((n) => ((inDegree.get(n.id) ?? 0) === 0 ? [n.id] : []));
  if (queue.length === 0 && nodes.length > 0) queue.push(nodes[0]!.id);
  for (const id of queue) layer.set(id, 0);

  const visits = new Map<string, number>();
  while (queue.length > 0) {
    relaxOutgoing(queue.shift()!, outgoing, layer, visits, nodes.length, queue);
  }
  for (const n of nodes) {
    if (!layer.has(n.id)) layer.set(n.id, 0);
  }
  return layer;
}

function groupByLayer(nodes: CodeTourFlowNode[], layer: Map<string, number>) {
  const columns = new Map<number, CodeTourFlowNode[]>();
  for (const node of nodes) {
    const col = layer.get(node.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }
  return columns;
}

function nodeCoords(direction: 'LR' | 'TD', colIdx: number, idx: number, offset: number) {
  if (direction === 'LR') {
    return {
      x: PAD + colIdx * (NODE_W + GAP_X),
      y: PAD + offset + idx * (NODE_H + GAP_Y),
    };
  }
  return {
    x: PAD + offset + idx * (NODE_W + GAP_X),
    y: PAD + colIdx * (NODE_H + GAP_Y),
  };
}

function computeLayout(diagram: CodeTourFlowDiagram) {
  const direction = diagram.direction ?? 'LR';
  const columns = groupByLayer(diagram.nodes, assignLayers(diagram.nodes, diagram.edges));
  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxStack = Math.max(1, ...sortedCols.map((c) => columns.get(c)!.length));
  const unit = direction === 'LR' ? NODE_H : NODE_W;
  const gap = direction === 'LR' ? GAP_Y : GAP_X;
  const maxSpan = maxStack * unit + (maxStack - 1) * gap;

  const positioned: PositionedNode[] = [];
  const byId = new Map<string, PositionedNode>();

  for (const colIdx of sortedCols) {
    const items = columns.get(colIdx)!;
    const stackSpan = items.length * unit + (items.length - 1) * gap;
    const offset = (maxSpan - stackSpan) / 2;
    items.forEach((node, idx) => {
      const { x, y } = nodeCoords(direction, colIdx, idx, offset);
      const item: PositionedNode = { node, x, y, width: NODE_W, height: NODE_H };
      positioned.push(item);
      byId.set(node.id, item);
    });
  }

  const width = Math.max(360, ...positioned.map((p) => p.x + p.width + PAD));
  const height = Math.max(140, ...positioned.map((p) => p.y + p.height + PAD));
  return { nodes: positioned, byId, width, height, direction };
}

const KIND_ACCENT: Record<CodeTourNodeKind, string> = {
  entry: 'hsl(var(--primary))',
  process: 'hsl(var(--muted-foreground))',
  data: 'hsl(var(--chart-2, var(--primary)))',
  decision: 'hsl(var(--chart-4, var(--primary)))',
  risk: 'hsl(var(--destructive))',
  external: 'hsl(var(--muted-foreground))',
};

function edgePath(from: PositionedNode, to: PositionedNode, direction: 'LR' | 'TD') {
  if (direction === 'LR') {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
    return {
      d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2 - 6,
    };
  }
  const x1 = from.x + from.width / 2;
  const y1 = from.y + from.height;
  const x2 = to.x + to.width / 2;
  const y2 = to.y;
  const dy = Math.max(24, Math.abs(y2 - y1) * 0.45);
  return {
    d: `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`,
    labelX: (x1 + x2) / 2,
    labelY: (y1 + y2) / 2 - 4,
  };
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function nodeStroke(isSelected: boolean, isHovered: boolean, kind: CodeTourNodeKind): string {
  if (isSelected || isHovered) return 'hsl(var(--primary))';
  if (kind === 'risk') return 'hsl(var(--destructive))';
  return 'hsl(var(--border))';
}

function FlowNodeDetails({
  node,
  width,
  clickable,
  isHovered,
}: {
  node: CodeTourFlowNode;
  width: number;
  clickable: boolean;
  isHovered: boolean;
}) {
  return (
    <>
      <text
        x={12}
        y={22}
        fill="hsl(var(--foreground))"
        fontSize={12}
        fontWeight={600}
        className="font-sans"
      >
        {truncate(node.label, 23)}
      </text>
      {node.sublabel && (
        <text
          x={12}
          y={38}
          fill="hsl(var(--muted-foreground))"
          fontSize={10.5}
          className="font-mono"
        >
          {truncate(node.sublabel, 25)}
        </text>
      )}
      {node.ref && (
        <text x={12} y={53} fill="hsl(var(--primary))" fontSize={9.5} className="font-mono">
          {truncate(formatCodeRef(node.ref), 28)}
        </text>
      )}
      {clickable && (
        <g transform={`translate(${width - 18}, 8)`} opacity={isHovered ? 1 : 0.6}>
          <ExternalLink width={11} height={11} color="hsl(var(--primary))" />
        </g>
      )}
    </>
  );
}

function nodeAriaLabel(node: CodeTourFlowNode): string {
  return node.ref ? `${node.label} — open ${formatCodeRef(node.ref)}` : node.label;
}

function handleNodeKeyDown(e: React.KeyboardEvent, onActivate: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    onActivate();
  }
}

function FlowNodeItem({
  item,
  isSelected,
  isHovered,
  onHover,
  onSelectRef,
}: {
  item: PositionedNode;
  isSelected: boolean;
  isHovered: boolean;
  onHover: (id: string | null) => void;
  onSelectRef?: (ref: CodeTourCodeRef) => void;
}) {
  const { node, x, y, width, height } = item;
  const kind = node.kind ?? 'process';
  const clickable = Boolean(node.ref && onSelectRef);
  const strokeWidth = isSelected || isHovered ? 2 : 1.25;
  const dash = kind === 'external' ? '4 3' : undefined;

  const activate = () => {
    if (node.ref && onSelectRef) onSelectRef(node.ref);
  };

  return (
    <g
      transform={`translate(${x}, ${y})`}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
      onClick={activate}
      onKeyDown={(e) => handleNodeKeyDown(e, activate)}
      tabIndex={clickable ? 0 : undefined}
      role={clickable ? 'button' : undefined}
      aria-label={nodeAriaLabel(node)}
      className={cn(clickable && 'cursor-pointer outline-none')}
      data-testid={`code-tour-flow-node-${node.id}`}
    >
      <rect
        width={width}
        height={height}
        rx={8}
        fill="hsl(var(--card))"
        stroke={nodeStroke(isSelected, isHovered, kind)}
        strokeWidth={strokeWidth}
        strokeDasharray={dash}
      />
      <rect x={0} y={6} width={3.5} height={height - 12} rx={2} fill={KIND_ACCENT[kind]} />
      <FlowNodeDetails node={node} width={width} clickable={clickable} isHovered={isHovered} />
    </g>
  );
}

function FlowEdgeItem({
  edge,
  from,
  to,
  direction,
  active,
  markerId,
}: {
  edge: CodeTourFlowEdge;
  from: PositionedNode;
  to: PositionedNode;
  direction: 'LR' | 'TD';
  active: boolean;
  markerId: string;
}) {
  const { d, labelX, labelY } = edgePath(from, to, direction);
  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke={active ? 'hsl(var(--primary))' : 'hsl(var(--border))'}
        strokeWidth={active ? 2 : 1.5}
        strokeDasharray={edge.style === 'dashed' ? '5 4' : undefined}
        markerEnd={`url(#${markerId}-${active ? 'arrow-active' : 'arrow'})`}
      />
      {edge.label && (
        <text
          x={labelX}
          y={labelY}
          textAnchor="middle"
          fill="hsl(var(--muted-foreground))"
          fontSize={10}
          className="font-sans"
        >
          {truncate(edge.label, 22)}
        </text>
      )}
    </g>
  );
}

export function InteractiveFlowDiagram({
  diagram,
  selectedPath,
  onSelectRef,
  className,
}: InteractiveFlowDiagramProps) {
  const markerId = useId();
  const [zoom, setZoom] = useState(1);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(() => computeLayout(diagram), [diagram]);

  return (
    <div
      className={cn('border-border bg-card/50 overflow-hidden rounded-md border', className)}
      data-testid="code-tour-flow-diagram"
    >
      <div className="border-border bg-muted/30 flex items-center justify-between gap-2 border-b px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-foreground truncate text-xs font-medium">
            {diagram.title ?? 'Interactive Flow'}
          </span>
          <span className="text-muted-foreground text-2xs">{diagram.nodes.length} nodes</span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            aria-label="Zoom out"
          >
            <ZoomOut className="icon-xs" />
          </Button>
          <span className="text-muted-foreground text-3xs min-w-[36px] text-center tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
            aria-label="Zoom in"
          >
            <ZoomIn className="icon-xs" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setZoom(1)}
            aria-label="Reset zoom"
          >
            <Maximize2 className="icon-xs" />
          </Button>
        </div>
      </div>

      <div className="overflow-auto p-2">
        <svg
          width={Math.round(layout.width * zoom)}
          height={Math.round(layout.height * zoom)}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="block select-none"
          role="img"
          aria-label={diagram.title ?? 'Interactive flow diagram'}
        >
          <defs>
            <marker
              id={`${markerId}-arrow`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="hsl(var(--muted-foreground))" />
            </marker>
            <marker
              id={`${markerId}-arrow-active`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="hsl(var(--primary))" />
            </marker>
          </defs>

          {diagram.edges.map((edge) => {
            const from = layout.byId.get(edge.from);
            const to = layout.byId.get(edge.to);
            if (!from || !to) return null;
            return (
              <FlowEdgeItem
                key={`${edge.from}->${edge.to}:${edge.label ?? ''}`}
                edge={edge}
                from={from}
                to={to}
                direction={layout.direction}
                active={hoveredId === edge.from || hoveredId === edge.to}
                markerId={markerId}
              />
            );
          })}

          {layout.nodes.map((item) => (
            <FlowNodeItem
              key={item.node.id}
              item={item}
              isSelected={Boolean(selectedPath && item.node.ref?.path === selectedPath)}
              isHovered={hoveredId === item.node.id}
              onHover={setHoveredId}
              onSelectRef={onSelectRef}
            />
          ))}
        </svg>
      </div>
    </div>
  );
}
