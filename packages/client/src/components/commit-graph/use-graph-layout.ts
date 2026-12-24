import { useMemo } from 'react';

import { computeGraphRows } from '@/lib/git-graph-lanes';
import { graphColorKey, graphLanePastel } from '@/lib/graph-colors';
import {
  graphBranchColorNameByHash,
  graphBranchTipHashByLabel,
  graphTrunkHash,
} from '@/lib/graph-refs';

/** Lane layout of the visible rows (computed once per entries / filter change). */
function graphLayout(entries: GraphLayoutEntries, isFiltering: boolean, trunk: GraphTrunk) {
  // While filtering, the surviving commits are no longer contiguous in topo
  // order, so the lane graph would render as a meaningless staircase. Show a
  // flat list instead: one standalone node per row, no connecting rails.
  if (isFiltering) {
    return {
      rows: entries.map(() => ({
        commitLane: 0,
        nodeColor: 0,
        segments: [],
      })),
      laneCount: 1,
    };
  }
  const colorNames = graphBranchColorNameByHash(entries, trunk.defaultBranch);
  return computeGraphRows(
    entries.map((e) => ({
      hash: e.hash,
      parentHashes: e.parentHashes,
    })),
    {
      trunkHash: graphTrunkHash(entries, trunk),
      // Each branch keeps one color, keyed on its name, whatever lane it lands on.
      colorKeyOf: (hash) => {
        const name = colorNames.get(hash);
        return name === undefined ? undefined : graphColorKey(name);
      },
      fallbackColorKeyOf: graphColorKey,
    },
  );
}

/** Which branch the first lane is for. */
interface GraphTrunk {
  /** Tip of the branch the graph is focused on: it wins over the default branch. */
  focusTip: string | null;
  defaultBranch: string | null;
}

type GraphLayoutEntries = readonly (Parameters<typeof graphBranchTipHashByLabel>[0][number] & {
  parentHashes: string[];
})[];

/**
 * Branch label → its tip's lane pastel, for the colored dots in the node
 * tooltip's parent-branch list (same color as the branch's chip and line).
 */
function branchColorsByLabel(
  entries: GraphLayoutEntries,
  layout: ReturnType<typeof graphLayout>,
): ReadonlyMap<string, string> {
  const rowIndexByHash = new Map(entries.map((e, index) => [e.hash, index]));
  const colors = new Map<string, string>();
  for (const [label, hash] of graphBranchTipHashByLabel(entries)) {
    const row = layout.rows[rowIndexByHash.get(hash) ?? -1];
    if (row) colors.set(label, graphLanePastel(row.nodeColor));
  }
  return colors;
}

/**
 * The graph's lane layout plus each branch's lane color, recomputed together.
 * The same commits give the same layout whatever branch is checked out.
 */
export function useGraphLayout(
  entries: GraphLayoutEntries,
  isFiltering: boolean,
  { focusTip, defaultBranch }: GraphTrunk,
) {
  return useMemo(() => {
    const layout = graphLayout(entries, isFiltering, { focusTip, defaultBranch });
    return { layout, branchColorByLabel: branchColorsByLabel(entries, layout) };
  }, [entries, isFiltering, focusTip, defaultBranch]);
}
