import { describe, expect, test } from 'bun:test';

import type { GraphRow } from '@/lib/git-graph-lanes';
import type { RebaseCopyLink } from '@/lib/rebase-events';
import {
  layoutRebaseRails,
  outerRebaseRailCount,
  roundedRebaseCopyLinkPath,
} from '@/lib/rebase-link-path';

/** A row with its node on `commitLane` and a rail passing through each of `through`. */
function row(commitLane: number, through: number[] = []): GraphRow {
  return {
    commitLane,
    nodeColor: 0,
    segments: through.map((lane) => ({ fromLane: lane, fromY: 0, toLane: lane, toY: 1, color: 0 })),
  };
}

function link(sourceHash: string, targetHash: string): RebaseCopyLink {
  return {
    event: null,
    sourceHash,
    sourceShortHash: sourceHash,
    targetHash,
    targetShortHash: targetHash,
    subject: 'feature',
  };
}

describe('layoutRebaseRails', () => {
  test('never runs over the nodes or the line of another branch', () => {
    // Regression: the rail took the next lane even with a branch on it, so the
    // dashed line covered that branch's avatars.
    const rows = [row(0), row(1), row(0, [1])];
    const rails = layoutRebaseRails([link('c', 'a')], ['a', 'b', 'c'], rows, 2);

    expect(rails.map((rail) => rail.railLane)).toEqual([2]);
    expect(outerRebaseRailCount(rails, 2)).toBe(1);
  });

  test('uses the next lane when it is free along its rows', () => {
    const rows = [row(0), row(0), row(1)];
    const rails = layoutRebaseRails([link('b', 'a')], ['a', 'b', 'c'], rows, 2);

    expect(rails.map((rail) => rail.railLane)).toEqual([1]);
    expect(outerRebaseRailCount(rails, 2)).toBe(0);
  });

  test('draws the commits of one rebase on a single rail', () => {
    // Regression: one full line per commit, whose dashes piled up into a solid one.
    const rows = [row(0), row(0), row(0), row(0)];
    const rails = layoutRebaseRails(
      [link('o2', 'c2'), link('o1', 'c1')],
      ['c2', 'c1', 'o2', 'o1'],
      rows,
      1,
    );

    expect(rails).toHaveLength(1);
    expect(rails[0].nodes.map((node) => [node.hash, node.isCopy])).toEqual([
      ['c2', true],
      ['c1', true],
      ['o2', false],
      ['o1', false],
    ]);
  });

  test('gives overlapping rebases different rails', () => {
    const rows = [row(0), row(1), row(0), row(0)];
    const rails = layoutRebaseRails(
      [link('d', 'a'), link('c', 'b')],
      ['a', 'b', 'c', 'd'],
      rows,
      2,
    );

    expect(new Set(rails.map((rail) => rail.railLane)).size).toBe(2);
  });

  test('skips a link with a commit that is not in the graph', () => {
    expect(layoutRebaseRails([link('gone', 'a')], ['a'], [row(0)], 1)).toEqual([]);
  });
});

describe('roundedRebaseCopyLinkPath', () => {
  test('routes rebase copy links like graph branch lines with rounded corners', () => {
    const path = roundedRebaseCopyLinkPath({
      sourceX: 50,
      sourceY: 100,
      targetX: 40,
      targetY: 20,
      railX: 90,
    });

    expect(path).toBe('M 50 100 L 86 100 Q 90 100 90 96 L 90 24 Q 90 20 86 20 L 40 20');
  });
});
