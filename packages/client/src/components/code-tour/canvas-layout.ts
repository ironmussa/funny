import type {
  CodeTourFlowDiagram,
  CodeTourFlowEdge,
  CodeTourFlowNode,
} from '@funny/shared/contracts/code-tour';

export interface PositionedNode {
  node: CodeTourFlowNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupBox {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const NODE_W = 224;
const NODE_H = 74;
const GAP_X = 76;
const GAP_Y = 42;
const PAD = 48;
const GROUP_PAD_X = 16;
const GROUP_PAD_TOP = 30;
const GROUP_PAD_BOTTOM = 16;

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

function computeGroups(positioned: PositionedNode[]): GroupBox[] {
  const buckets = new Map<string, PositionedNode[]>();
  for (const item of positioned) {
    if (!item.node.group) continue;
    const list = buckets.get(item.node.group) ?? [];
    list.push(item);
    buckets.set(item.node.group, list);
  }

  const boxes: GroupBox[] = [];
  for (const [name, items] of buckets) {
    const minX = Math.min(...items.map((i) => i.x));
    const minY = Math.min(...items.map((i) => i.y));
    const maxX = Math.max(...items.map((i) => i.x + i.width));
    const maxY = Math.max(...items.map((i) => i.y + i.height));
    boxes.push({
      name,
      x: minX - GROUP_PAD_X,
      y: minY - GROUP_PAD_TOP,
      width: maxX - minX + GROUP_PAD_X * 2,
      height: maxY - minY + GROUP_PAD_TOP + GROUP_PAD_BOTTOM,
    });
  }
  return boxes;
}

export function computeCanvasLayout(diagram: CodeTourFlowDiagram) {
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

  const groups = computeGroups(positioned);
  const width = Math.max(480, ...positioned.map((p) => p.x + p.width + PAD));
  const height = Math.max(220, ...positioned.map((p) => p.y + p.height + PAD));
  return { nodes: positioned, byId, groups, width, height, direction };
}

export function computeEdgePath(from: PositionedNode, to: PositionedNode, direction: 'LR' | 'TD') {
  if (direction === 'LR') {
    const x1 = from.x + from.width;
    const y1 = from.y + from.height / 2;
    const x2 = to.x;
    const y2 = to.y + to.height / 2;
    const dx = Math.max(32, Math.abs(x2 - x1) * 0.45);
    return {
      d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2 - 8,
    };
  }
  const x1 = from.x + from.width / 2;
  const y1 = from.y + from.height;
  const x2 = to.x + to.width / 2;
  const y2 = to.y;
  const dy = Math.max(28, Math.abs(y2 - y1) * 0.45);
  return {
    d: `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`,
    labelX: (x1 + x2) / 2,
    labelY: (y1 + y2) / 2 - 6,
  };
}
