import type { GraphRow } from '@/lib/git-graph-lanes';
import type { RebaseCopyLink } from '@/lib/rebase-events';

const REBASE_LINK_CORNER_RADIUS = 4;
/** Rails added right of the lanes at most; the links that need more share the last one. */
const MAX_OUTER_RAILS = 3;

/** A commit that a rebase copied, or the copy it made. */
export interface RebaseRailNode {
  hash: string;
  index: number;
  lane: number;
  /** The commit is a copy: its end of the link has the arrowhead. */
  isCopy: boolean;
}

/** The copies of one rebase, drawn as one vertical rail with a branch to each commit. */
export interface RebaseRail {
  key: string;
  /** The lane the vertical part runs in, free of rails and nodes along its rows. */
  railLane: number;
  /** The linked commits, from the top row to the bottom one; always two or more. */
  nodes: RebaseRailNode[];
}

interface PlacedLink {
  source: RebaseRailNode;
  target: RebaseRailNode;
  start: number;
  end: number;
}

/** The links whose two commits are laid out, by rebase and by the lanes they join. */
function groupPlacedLinks(
  links: RebaseCopyLink[],
  hashes: readonly string[],
  rows: readonly GraphRow[],
): Map<string, PlacedLink[]> {
  const indexByHash = new Map(hashes.map((hash, index) => [hash, index]));
  const place = (hash: string, isCopy: boolean): RebaseRailNode | null => {
    const index = indexByHash.get(hash);
    const row = index === undefined ? undefined : rows[index];
    return index === undefined || !row ? null : { hash, index, lane: row.commitLane, isCopy };
  };
  const groups = new Map<string, PlacedLink[]>();
  for (const link of links) {
    const source = place(link.sourceHash, false);
    const target = place(link.targetHash, true);
    if (!source || !target || source.index === target.index) continue;
    const key = `${link.event?.id ?? 'copy'}:${source.lane}:${target.lane}`;
    const placed = {
      source,
      target,
      start: Math.min(source.index, target.index),
      end: Math.max(source.index, target.index),
    };
    const group = groups.get(key);
    if (group) group.push(placed);
    else groups.set(key, [placed]);
  }
  return groups;
}

/** Joins the links of one group whose rows overlap: apart, their dashes would pile up. */
function mergeOverlapping(links: PlacedLink[]): RebaseRailNode[][] {
  const runs: { end: number; nodes: Map<string, RebaseRailNode> }[] = [];
  for (const link of links.toSorted((a, b) => a.start - b.start)) {
    let run = runs.at(-1);
    if (!run || link.start > run.end) {
      run = { end: link.end, nodes: new Map() };
      runs.push(run);
    }
    run.end = Math.max(run.end, link.end);
    if (!run.nodes.has(link.source.hash)) run.nodes.set(link.source.hash, link.source);
    run.nodes.set(link.target.hash, link.target);
  }
  return runs.map((run) => [...run.nodes.values()].toSorted((a, b) => a.index - b.index));
}

/** Answers whether a lane has a node or a drawn rail between two rows (both included). */
function laneOccupancy(rows: readonly GraphRow[], laneCount: number) {
  // Per lane, how many of the rows before each index use it.
  const usedBefore = Array.from({ length: laneCount }, () => new Uint32Array(rows.length + 1));
  rows.forEach((row, index) => {
    const used = new Set([row.commitLane]);
    for (const segment of row.segments) {
      if (segment.reserved) continue;
      used.add(segment.fromLane);
      used.add(segment.toLane);
    }
    usedBefore.forEach((counts, lane) => {
      counts[index + 1] = counts[index] + (used.has(lane) ? 1 : 0);
    });
  });
  return (lane: number, start: number, end: number): boolean => {
    const counts = usedBefore[lane];
    return counts !== undefined && counts[end + 1] > counts[start];
  };
}

/**
 * Where each rebase's links run. A rail takes the first lane right of its commits
 * that no branch and no other rail uses along its rows, so it never crosses an
 * avatar or hides a branch's line; with none free it goes right of every lane.
 */
export function layoutRebaseRails(
  links: RebaseCopyLink[],
  hashes: readonly string[],
  rows: readonly GraphRow[],
  laneCount: number,
): RebaseRail[] {
  const groups = groupPlacedLinks(links, hashes, rows);
  if (groups.size === 0) return [];
  const runs = [...groups]
    .flatMap(([key, group]) =>
      mergeOverlapping(group).map((nodes) => ({ key: `${key}:${nodes[0].hash}`, nodes })),
    )
    // The shortest first, so a long rail goes around the short ones.
    .toSorted((a, b) => rowSpan(a.nodes) - rowSpan(b.nodes));

  const isOccupied = laneOccupancy(rows, laneCount);
  const lastLane = laneCount + MAX_OUTER_RAILS - 1;
  const rails: RebaseRail[] = [];
  for (const { key, nodes } of runs) {
    const start = nodes[0].index;
    const end = nodes[nodes.length - 1].index;
    const isTaken = (lane: number) =>
      isOccupied(lane, start, end) ||
      rails.some(
        (rail) =>
          rail.railLane === lane &&
          rail.nodes[0].index <= end &&
          rail.nodes[rail.nodes.length - 1].index >= start,
      );
    let railLane = Math.max(...nodes.map((node) => node.lane)) + 1;
    while (railLane < lastLane && isTaken(railLane)) railLane += 1;
    rails.push({ key, railLane, nodes });
  }
  return rails;
}

function rowSpan(nodes: RebaseRailNode[]): number {
  return nodes[nodes.length - 1].index - nodes[0].index;
}

/** How many lanes the rails need right of the branches' lanes. */
export function outerRebaseRailCount(rails: readonly RebaseRail[], laneCount: number): number {
  return rails.reduce((count, rail) => Math.max(count, rail.railLane - laneCount + 1), 0);
}

export function roundedRebaseCopyLinkPath({
  sourceX,
  sourceY,
  targetX,
  targetY,
  railX,
  radius = REBASE_LINK_CORNER_RADIUS,
}: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  railX: number;
  radius?: number;
}): string {
  const yDelta = targetY - sourceY;
  const sourceToRail = railX - sourceX;
  const railToTarget = targetX - railX;
  if (yDelta === 0 || sourceToRail === 0 || railToTarget === 0) {
    return `M ${sourceX} ${sourceY} L ${railX} ${sourceY} L ${railX} ${targetY} L ${targetX} ${targetY}`;
  }

  const yDirection = Math.sign(yDelta);
  const sourceDirection = Math.sign(sourceToRail);
  const targetDirection = Math.sign(railToTarget);
  const sourceRadius = Math.min(radius, Math.abs(sourceToRail), Math.abs(yDelta) / 2);
  const targetRadius = Math.min(radius, Math.abs(railToTarget), Math.abs(yDelta) / 2);

  return [
    `M ${sourceX} ${sourceY}`,
    `L ${railX - sourceDirection * sourceRadius} ${sourceY}`,
    `Q ${railX} ${sourceY} ${railX} ${sourceY + yDirection * sourceRadius}`,
    `L ${railX} ${targetY - yDirection * targetRadius}`,
    `Q ${railX} ${targetY} ${railX + targetDirection * targetRadius} ${targetY}`,
    `L ${targetX} ${targetY}`,
  ].join(' ');
}
