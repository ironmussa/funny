import type {
  CodeTourCodeRef,
  CodeTourFlowDiagram,
  CodeTourFlowEdge,
  CodeTourFlowNode,
  CodeTourNodeKind,
} from '@funny/shared/contracts/code-tour';
import { formatCodeRef } from '@funny/shared/contracts/code-tour';
import { ExternalLink, Focus, Maximize2, Move, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import {
  computeCanvasLayout,
  computeEdgePath,
  type GroupBox,
  type PositionedNode,
} from './canvas-layout';

interface InteractiveFlowDiagramProps {
  diagram: CodeTourFlowDiagram;
  selectedPath?: string | null;
  onSelectRef?: (ref: CodeTourCodeRef) => void;
  fillHeight?: boolean;
  className?: string;
}

const MIN_SCALE = 0.35;
const MAX_SCALE = 2.4;

const KIND_META: Record<CodeTourNodeKind, { accent: string; pill: string }> = {
  entry: { accent: 'hsl(var(--primary))', pill: 'ENTRY' },
  process: { accent: 'hsl(var(--muted-foreground))', pill: 'STEP' },
  data: { accent: 'hsl(var(--chart-2, var(--primary)))', pill: 'DATA' },
  decision: { accent: 'hsl(var(--chart-4, var(--primary)))', pill: 'BRANCH' },
  risk: { accent: 'hsl(var(--destructive))', pill: 'RISK' },
  external: { accent: 'hsl(var(--muted-foreground))', pill: 'EXT' },
};

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function nodeStroke(isSelected: boolean, isHovered: boolean, kind: CodeTourNodeKind): string {
  if (isSelected || isHovered) return 'hsl(var(--primary))';
  if (kind === 'risk') return 'hsl(var(--destructive))';
  return 'hsl(var(--border))';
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

function useCanvasViewport(contentWidth: number, contentHeight: number) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const stateRef = useRef({ scale, pan });
  useLayoutEffect(() => {
    stateRef.current = { scale, pan };
  }, [scale, pan]);

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const fitScale = clampScale(
      Math.min((rect.width - 32) / contentWidth, (rect.height - 32) / contentHeight, 1.15),
    );
    const x = (rect.width - contentWidth * fitScale) / 2;
    const y = (rect.height - contentHeight * fitScale) / 2;
    setScale(Number(fitScale.toFixed(2)));
    setPan({ x: Math.round(x), y: Math.round(y) });
  }, [contentWidth, contentHeight]);

  useEffect(() => {
    fitToView();
  }, [fitToView]);

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = viewportRef.current;
    const { scale: prevScale, pan: prevPan } = stateRef.current;
    const nextScale = clampScale(Number((prevScale * factor).toFixed(3)));
    if (nextScale === prevScale) return;

    if (!el || clientX === undefined || clientY === undefined) {
      const rect = el?.getBoundingClientRect();
      const cx = rect ? rect.width / 2 : 0;
      const cy = rect ? rect.height / 2 : 0;
      const worldX = (cx - prevPan.x) / prevScale;
      const worldY = (cy - prevPan.y) / prevScale;
      setScale(nextScale);
      setPan({ x: cx - worldX * nextScale, y: cy - worldY * nextScale });
      return;
    }

    const rect = el.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const worldX = (mx - prevPan.x) / prevScale;
    const worldY = (my - prevPan.y) / prevScale;
    setScale(nextScale);
    setPan({ x: mx - worldX * nextScale, y: my - worldY * nextScale });
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomAt(factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('[data-canvas-node="true"]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragOrigin.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current) return;
    const dx = e.clientX - dragOrigin.current.x;
    const dy = e.clientY - dragOrigin.current.y;
    setPan({ x: dragOrigin.current.panX + dx, y: dragOrigin.current.panY + dy });
  };

  const endDrag = () => {
    dragOrigin.current = null;
    setDragging(false);
  };

  return {
    viewportRef,
    scale,
    pan,
    dragging,
    fitToView,
    zoomAt,
    reset: () => {
      setScale(1);
      setPan({ x: 16, y: 16 });
    },
    onPointerDown,
    onPointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
  };
}

function FlowGroupFrame({ box }: { box: GroupBox }) {
  return (
    <g>
      <rect
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        rx={12}
        fill="hsl(var(--muted) / 0.35)"
        stroke="hsl(var(--border))"
        strokeWidth={1}
        strokeDasharray="6 4"
      />
      <text
        x={box.x + 12}
        y={box.y + 18}
        fill="hsl(var(--muted-foreground))"
        fontSize={10}
        fontWeight={600}
        letterSpacing="0.06em"
        className="font-sans uppercase"
      >
        {truncate(box.name, 26)}
      </text>
    </g>
  );
}

function FlowNodeDetails({
  node,
  kind,
  width,
  clickable,
  isHovered,
}: {
  node: CodeTourFlowNode;
  kind: CodeTourNodeKind;
  width: number;
  clickable: boolean;
  isHovered: boolean;
}) {
  const meta = KIND_META[kind];
  return (
    <>
      <text
        x={14}
        y={16}
        fill={meta.accent}
        fontSize={8.5}
        fontWeight={700}
        letterSpacing="0.06em"
        className="font-sans"
      >
        {meta.pill}
      </text>
      <text
        x={14}
        y={34}
        fill="hsl(var(--foreground))"
        fontSize={12.5}
        fontWeight={600}
        className="font-sans"
      >
        {truncate(node.label, 25)}
      </text>
      {node.sublabel && (
        <text
          x={14}
          y={50}
          fill="hsl(var(--muted-foreground))"
          fontSize={10.5}
          className="font-mono"
        >
          {truncate(node.sublabel, 28)}
        </text>
      )}
      {node.ref && (
        <text x={14} y={65} fill="hsl(var(--primary))" fontSize={9.5} className="font-mono">
          {truncate(formatCodeRef(node.ref), 32)}
        </text>
      )}
      {clickable && (
        <g transform={`translate(${width - 20}, 9)`} opacity={isHovered ? 1 : 0.65}>
          <ExternalLink width={11} height={11} color="hsl(var(--primary))" />
        </g>
      )}
    </>
  );
}

function FlowNodeItem({
  item,
  isSelected,
  isHovered,
  shadowId,
  onHover,
  onSelectRef,
}: {
  item: PositionedNode;
  isSelected: boolean;
  isHovered: boolean;
  shadowId: string;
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
      data-canvas-node="true"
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
        rx={10}
        fill="hsl(var(--card))"
        stroke={nodeStroke(isSelected, isHovered, kind)}
        strokeWidth={strokeWidth}
        strokeDasharray={dash}
        filter={`url(#${shadowId})`}
      />
      <rect x={0} y={8} width={4} height={height - 16} rx={2} fill={KIND_META[kind].accent} />
      <FlowNodeDetails
        node={node}
        kind={kind}
        width={width}
        clickable={clickable}
        isHovered={isHovered}
      />
    </g>
  );
}

function EdgeLabelPill({
  label,
  x,
  y,
  active,
}: {
  label: string;
  x: number;
  y: number;
  active: boolean;
}) {
  const pillW = Math.max(44, label.length * 6.2 + 12);
  return (
    <g transform={`translate(${x}, ${y})`}>
      <rect
        x={-pillW / 2}
        y={-11}
        width={pillW}
        height={16}
        rx={8}
        fill="hsl(var(--background))"
        stroke={active ? 'hsl(var(--primary))' : 'hsl(var(--border))'}
        strokeWidth={1}
      />
      <text
        x={0}
        y={0.5}
        textAnchor="middle"
        fill={active ? 'hsl(var(--foreground))' : 'hsl(var(--muted-foreground))'}
        fontSize={9.5}
        className="font-sans"
      >
        {label}
      </text>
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
  const { d, labelX, labelY } = computeEdgePath(from, to, direction);
  const label = edge.label ? truncate(edge.label, 24) : null;
  const stroke = active ? 'hsl(var(--primary))' : 'hsl(var(--border))';
  const marker = `url(#${markerId}-${active ? 'arrow-active' : 'arrow'})`;

  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke={stroke}
        strokeWidth={active ? 2.25 : 1.6}
        strokeDasharray={edge.style === 'dashed' ? '5 4' : undefined}
        markerEnd={marker}
      />
      {label && <EdgeLabelPill label={label} x={labelX} y={labelY} active={active} />}
    </g>
  );
}

export function InteractiveFlowDiagram({
  diagram,
  selectedPath,
  onSelectRef,
  fillHeight = false,
  className,
}: InteractiveFlowDiagramProps) {
  const idPrefix = useId();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const layout = useMemo(() => computeCanvasLayout(diagram), [diagram]);
  const {
    viewportRef,
    scale,
    pan,
    dragging,
    fitToView,
    zoomAt,
    reset,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
  } = useCanvasViewport(layout.width, layout.height);

  return (
    <div
      className={cn(
        'border-border bg-background relative flex flex-col overflow-hidden rounded-lg border',
        fillHeight ? 'h-full min-h-[360px]' : 'h-[380px]',
        className,
      )}
      data-testid="code-tour-flow-diagram"
    >
      <div className="border-border bg-muted/30 flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-foreground truncate text-xs font-medium">
            {diagram.title ?? 'Interactive Canvas'}
          </span>
          <span className="text-muted-foreground text-2xs">
            {diagram.nodes.length} nodes · {diagram.edges.length} edges
          </span>
          <span className="text-muted-foreground text-2xs hidden items-center gap-1 sm:inline-flex">
            <Move className="h-3 w-3" />
            Drag to pan · Scroll to zoom
          </span>
        </div>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => zoomAt(0.85)}
            aria-label="Zoom out"
          >
            <ZoomOut className="icon-xs" />
          </Button>
          <span className="text-muted-foreground text-3xs min-w-[38px] text-center tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => zoomAt(1.18)}
            aria-label="Zoom in"
          >
            <ZoomIn className="icon-xs" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={fitToView}
            aria-label="Fit to view"
          >
            <Focus className="icon-xs" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={reset}
            aria-label="Reset zoom to 100%"
          >
            <Maximize2 className="icon-xs" />
          </Button>
        </div>
      </div>

      <div
        ref={viewportRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className={cn(
          'relative min-h-0 flex-1 overflow-hidden select-none',
          dragging ? 'cursor-grabbing' : 'cursor-grab',
        )}
      >
        <svg
          className="h-full w-full"
          role="img"
          aria-label={diagram.title ?? 'Interactive flow diagram'}
        >
          <defs>
            <pattern
              id={`${idPrefix}-dots`}
              width={20 * scale}
              height={20 * scale}
              patternUnits="userSpaceOnUse"
              x={pan.x % (20 * scale)}
              y={pan.y % (20 * scale)}
            >
              <circle
                cx={1.5}
                cy={1.5}
                r={Math.max(0.8, 1.1 * scale)}
                fill="hsl(var(--border) / 0.7)"
              />
            </pattern>
            <filter id={`${idPrefix}-shadow`} x="-10%" y="-10%" width="120%" height="130%">
              <feDropShadow
                dx="0"
                dy="2"
                stdDeviation="3"
                floodColor="hsl(var(--foreground))"
                floodOpacity="0.08"
              />
            </filter>
            <marker
              id={`${idPrefix}-arrow`}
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
              id={`${idPrefix}-arrow-active`}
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

          <rect width="100%" height="100%" fill={`url(#${idPrefix}-dots)`} />

          <g transform={`translate(${pan.x}, ${pan.y}) scale(${scale})`}>
            {layout.groups.map((box) => (
              <FlowGroupFrame key={box.name} box={box} />
            ))}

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
                  markerId={idPrefix}
                />
              );
            })}

            {layout.nodes.map((item) => (
              <FlowNodeItem
                key={item.node.id}
                item={item}
                isSelected={Boolean(selectedPath && item.node.ref?.path === selectedPath)}
                isHovered={hoveredId === item.node.id}
                shadowId={`${idPrefix}-shadow`}
                onHover={setHoveredId}
                onSelectRef={onSelectRef}
              />
            ))}
          </g>
        </svg>
      </div>
    </div>
  );
}
