import { describe, expect, test } from 'bun:test';

import { computeGraphRows, type GraphCommit, graphWipRail } from '@/lib/git-graph-lanes';

/** Convenience: build a commit in topo order. */
const c = (hash: string, ...parents: string[]): GraphCommit => ({ hash, parentHashes: parents });

describe('computeGraphRows', () => {
  test('empty input yields no rows but a minimum lane count of 1', () => {
    const layout = computeGraphRows([]);
    expect(layout.rows).toHaveLength(0);
    expect(layout.laneCount).toBe(1);
  });

  test('linear history stays in a single lane', () => {
    // A -> B -> C  (A is the tip/child, C the root)
    const layout = computeGraphRows([c('A', 'B'), c('B', 'C'), c('C')]);
    expect(layout.laneCount).toBe(1);
    expect(layout.rows.map((r) => r.commitLane)).toEqual([0, 0, 0]);

    // Tip A has no incoming child, just an edge down to its parent.
    expect(layout.rows[0].segments).toEqual([
      { fromLane: 0, fromY: 0.5, toLane: 0, toY: 1, color: 0 },
    ]);
    // Root C converges from its child but emits no parent edge.
    expect(layout.rows[2].segments).toEqual([
      { fromLane: 0, fromY: 0, toLane: 0, toY: 0.5, color: 0 },
    ]);
  });

  test('merge commit opens a second lane and routes both parents', () => {
    // M (merge of P1, P2) -> both reach base B
    const layout = computeGraphRows([c('M', 'P1', 'P2'), c('P1', 'B'), c('P2', 'B'), c('B')]);

    expect(layout.laneCount).toBe(2);
    // The merge node sits in lane 0 and emits two downward edges.
    const mergeRow = layout.rows[0];
    expect(mergeRow.commitLane).toBe(0);
    const parentEdges = mergeRow.segments.filter((s) => s.fromY === 0.5 && s.toY === 1);
    expect(parentEdges).toHaveLength(2);
    expect(parentEdges.map((s) => s.toLane).sort()).toEqual([0, 1]);

    // P2 lives in lane 1, then merges back into base on lane 0.
    expect(layout.rows[2].commitLane).toBe(1);
    // Base collapses back to a single lane.
    expect(layout.rows[3].commitLane).toBe(0);
  });

  test('two tips off a shared base keep their own lanes and fan in at the base', () => {
    // X and Y both branch from base B, with no child link between them.
    const layout = computeGraphRows([c('X', 'B'), c('Y', 'B'), c('B')]);
    expect(layout.laneCount).toBe(2);
    expect(layout.rows.map((r) => r.commitLane)).toEqual([0, 1, 0]);
    // GitKraken-style: Y keeps its OWN lane (1) down to the base rather than
    // collapsing into X's lane one row early — the convergence is drawn at B.
    const yParentEdge = layout.rows[1].segments.find((s) => s.fromY === 0.5 && s.toY === 1);
    expect(yParentEdge?.toLane).toBe(1);
    // The base row receives a converging edge from BOTH lanes 0 and 1.
    const baseConverges = layout.rows[2].segments.filter((s) => s.fromY === 0 && s.toY === 0.5);
    expect(baseConverges.map((s) => s.fromLane).sort()).toEqual([0, 1]);
  });

  test('many sibling branches off one base fan out (dependabot-style)', () => {
    // A trunk commit T and five independent branch tips D1..D5 all share base B.
    // This mirrors a set of dependabot branches off the same commit: GitKraken
    // draws them as parallel rails that all converge at B, NOT stacked in one
    // reused lane with short merge stubs (the pre-fix behavior).
    const layout = computeGraphRows([
      c('T', 'B'),
      c('D1', 'B'),
      c('D2', 'B'),
      c('D3', 'B'),
      c('D4', 'B'),
      c('D5', 'B'),
      c('B'),
    ]);
    // Trunk + 5 tips = 6 distinct lanes held open down to the base.
    expect(layout.laneCount).toBe(6);
    expect(layout.rows.slice(0, 6).map((r) => r.commitLane)).toEqual([0, 1, 2, 3, 4, 5]);
    // Each tip emits its parent edge straight down its OWN lane (no collapse).
    for (let i = 0; i < 6; i++) {
      const edge = layout.rows[i].segments.find((s) => s.fromY === 0.5 && s.toY === 1);
      expect(edge?.toLane).toBe(i);
    }
    // The base sits back in lane 0 and every lane converges into it.
    const baseRow = layout.rows[6];
    expect(baseRow.commitLane).toBe(0);
    const converges = baseRow.segments.filter((s) => s.fromY === 0 && s.toY === 0.5);
    expect(converges.map((s) => s.fromLane).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test('date-order interleaving keeps two adjacent side-branch tips in distinct lanes', () => {
    // Reproduces the reported dependabot layout once the log is ordered by date:
    //   M  master child of P            (lane 0)
    //   A  dev-deps tip, child of P     (56m)
    //   F  fix-client tip, child of T   (57m) — interleaved between A and P
    //   P  production (child of I)      (63m)
    //   T  typescript (child of I)      (72m)
    //   I  i18next (window root)
    // A and F are adjacent rows on DIFFERENT branches, so they must land in
    // different lanes — otherwise their nodes overlap in one column.
    const layout = computeGraphRows([
      c('M', 'P'),
      c('A', 'P'),
      c('F', 'T'),
      c('P', 'I'),
      c('T', 'I'),
      c('I'),
    ]);
    const [rM, rA, rF, rP] = layout.rows;
    expect(rM.commitLane).toBe(0);
    // The two interleaved tips (A above F) occupy separate lanes — no overlap.
    expect(rA.commitLane).not.toBe(rF.commitLane);
    // Each tip emits its parent edge down its OWN node lane.
    expect(rA.segments.find((s) => s.fromY === 0.5 && s.toY === 1)?.toLane).toBe(rA.commitLane);
    expect(rF.segments.find((s) => s.fromY === 0.5 && s.toY === 1)?.toLane).toBe(rF.commitLane);
    // F's row neighbour below (P, on the trunk) is a different branch, so it
    // sits in a different lane too. (T, reached later, is F's own parent and
    // legitimately shares F's lane — that's the F→T chain, not an overlap.)
    expect(rF.commitLane).not.toBe(rP.commitLane);
  });

  test('root commit (no parents) emits no parent edge', () => {
    const layout = computeGraphRows([c('only')]);
    expect(layout.rows[0].commitLane).toBe(0);
    expect(layout.rows[0].segments).toHaveLength(0);
  });

  test('windowed log: a parent outside the window terminates its lane cleanly', () => {
    // The graph-log endpoint is paginated, so the last row's parent often falls
    // outside the fetched window. The module documents this as a supported case
    // ("parents outside the window simply terminate their lane"). The commit
    // must still render a downward edge toward its (off-window) parent without
    // opening extra lanes or producing a dangling node row.
    const layout = computeGraphRows([c('A', 'B')]); // B is never emitted as a node
    expect(layout.rows).toHaveLength(1);
    expect(layout.laneCount).toBe(1);
    expect(layout.rows[0].commitLane).toBe(0);
    expect(layout.rows[0].segments).toEqual([
      { fromLane: 0, fromY: 0.5, toLane: 0, toY: 1, color: 0 },
    ]);
  });

  test('windowed log: two tips sharing an off-window parent reuse its lane', () => {
    // Both A and B point at Z, which is outside the window. They must converge
    // on a single lane for Z rather than each opening its own.
    const layout = computeGraphRows([c('A', 'Z'), c('B', 'Z')]);
    const aParent = layout.rows[0].segments.find((s) => s.fromY === 0.5 && s.toY === 1);
    const bParent = layout.rows[1].segments.find((s) => s.fromY === 0.5 && s.toY === 1);
    expect(aParent?.toLane).toBe(0);
    expect(bParent?.toLane).toBe(0); // reuses Z's existing lane, not a new one
  });

  test('octopus merge routes all three parents to distinct lanes', () => {
    // A 3-parent merge exercises the parent loop beyond the binary-merge case.
    const layout = computeGraphRows([
      c('M', 'P1', 'P2', 'P3'),
      c('P1', 'B'),
      c('P2', 'B'),
      c('P3', 'B'),
      c('B'),
    ]);
    expect(layout.laneCount).toBe(3);
    const parentEdges = layout.rows[0].segments.filter((s) => s.fromY === 0.5 && s.toY === 1);
    expect(parentEdges).toHaveLength(3);
    expect(parentEdges.map((s) => s.toLane).sort()).toEqual([0, 1, 2]);
    // Everything collapses back to the shared base on lane 0.
    expect(layout.rows[4].commitLane).toBe(0);
  });
});

describe('computeGraphRows with trunkHash', () => {
  test('the trunk keeps lane 0, reserved above its tip; newer branches curve into it', () => {
    // R (origin/master) and F (PR branch) both sit on the trunk tip H, newer than it.
    const commits = [c('R', 'H'), c('F', 'H'), c('H', 'P'), c('P')];

    const plain = computeGraphRows(commits);
    expect(plain.rows.map((r) => r.commitLane)).toEqual([0, 1, 0, 0]);

    const layout = computeGraphRows(commits, { trunkHash: 'H' });
    expect(layout.rows.map((r) => r.commitLane)).toEqual([1, 2, 0, 0]);
    const reserved = layout.rows.map((r) => r.segments.filter((s) => s.reserved));
    expect(reserved.map((segments) => segments.length)).toEqual([1, 1, 1, 0]);
    expect(reserved.flat().every((s) => s.fromLane === 0 && s.toLane === 0)).toBe(true);
    // The other branches converge into the tip from the side.
    expect(
      layout.rows[2].segments
        .filter((s) => s.toY === 0.5 && !s.reserved)
        .map((s) => s.fromLane)
        .sort(),
    ).toEqual([1, 2]);
  });

  test('a trunk outside the window changes nothing', () => {
    const commits = [c('A', 'B'), c('B')];
    expect(computeGraphRows(commits, { trunkHash: 'Z' })).toEqual(computeGraphRows(commits));
  });
});

describe('graphWipRail', () => {
  test('runs down the reserved lane to a HEAD on the trunk tip', () => {
    const { rows } = computeGraphRows([c('F', 'H'), c('H', 'P'), c('P')], { trunkHash: 'H' });
    const rail = graphWipRail(rows, 1);
    expect(rail?.lane).toBe(0);
    expect(rail?.into).toMatchObject({ fromLane: 0, fromY: 0, toLane: 0, toY: 0.5 });
  });

  test("runs down HEAD's own lane when nothing is on it above", () => {
    // M is the trunk tip, F (HEAD) an older branch tip on lane 1.
    const { rows } = computeGraphRows([c('M', 'P'), c('F', 'P'), c('P')], { trunkHash: 'M' });
    expect(rows[1].commitLane).toBe(1);
    expect(graphWipRail(rows, 1)).toMatchObject({
      lane: 1,
      through: { fromLane: 1, fromY: 0, toLane: 1, toY: 1 },
      into: { fromLane: 1, toLane: 1, toY: 0.5 },
    });
  });

  test('takes a free lane and turns into HEAD when its lane is busy above', () => {
    // A child N sits on HEAD F (lane 1), so that lane is N's line down to F.
    const { rows, laneCount } = computeGraphRows([c('M', 'P'), c('N', 'F'), c('F', 'P'), c('P')], {
      trunkHash: 'M',
    });
    expect(rows[2].commitLane).toBe(1);
    const rail = graphWipRail(rows, 2);
    expect(rail?.lane).toBe(laneCount);
    expect(rail?.into).toMatchObject({ fromLane: laneCount, toLane: 1, toY: 0.5 });
  });

  test('is absent when HEAD is not among the rows', () => {
    const { rows } = computeGraphRows([c('A')]);
    expect(graphWipRail(rows, -1)).toBeNull();
  });
});

describe('computeGraphRows branch colors', () => {
  // Branch tips: F = feature, M = main. Keys stand in for hashed branch names.
  const keys: Record<string, number> = { F: 100, M: 200 };
  const colorKeyOf = (hash: string) => keys[hash];
  const fallbackColorKeyOf = (hash: string) => 900 + hash.charCodeAt(0);

  test('a branch keeps its color whatever lane it lands on', () => {
    // feature tip F is newer than main tip M; both fork from B.
    const featureFirst = computeGraphRows([c('F', 'B'), c('M', 'B'), c('B')], {
      colorKeyOf,
      fallbackColorKeyOf,
    });
    // Reserving lane 0 for the trunk M moves feature off lane 0.
    const mainFirst = computeGraphRows([c('F', 'B'), c('M', 'B'), c('B')], {
      trunkHash: 'M',
      colorKeyOf,
      fallbackColorKeyOf,
    });
    expect(featureFirst.rows[0].commitLane).not.toBe(mainFirst.rows[0].commitLane);
    for (const layout of [featureFirst, mainFirst]) {
      expect(layout.rows[0].nodeColor).toBe(100);
      expect(layout.rows[1].nodeColor).toBe(200);
      // Each tip's rail down to the fork point keeps the tip's color.
      const featureLane = layout.rows[0].commitLane;
      const featureSegments = layout.rows[0].segments.filter((s) => s.fromLane === featureLane);
      expect(featureSegments.map((s) => s.color)).toEqual([100]);
    }
  });

  test('an unnamed commit inherits its child rail color; a tip recolors the rail below it', () => {
    // F (feature) -> X (unnamed) -> M (main tip) -> R
    const layout = computeGraphRows([c('F', 'X'), c('X', 'M'), c('M', 'R'), c('R')], {
      colorKeyOf,
      fallbackColorKeyOf,
    });
    expect(layout.rows.map((r) => r.nodeColor)).toEqual([100, 100, 200, 200]);
    // The line coming into M is still the feature's; the one leaving it is main's.
    expect(layout.rows[2].segments).toEqual([
      { fromLane: 0, fromY: 0, toLane: 0, toY: 0.5, color: 100 },
      { fromLane: 0, fromY: 0.5, toLane: 0, toY: 1, color: 200 },
    ]);
  });

  test('a merged side branch with no name gets a color keyed on its commit', () => {
    // M merges S (unnamed) into main.
    const layout = computeGraphRows([c('M', 'A', 'S'), c('S', 'A'), c('A')], {
      colorKeyOf,
      fallbackColorKeyOf,
    });
    expect(layout.rows[1].nodeColor).toBe(fallbackColorKeyOf('S'));
  });
});
