import { describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';

import { BRANCH_HIGHLIGHT_TEXT_CLASSES } from '@/components/BranchBadge';
import { GraphGutter } from '@/components/commit-graph/GraphGutter';
import { GRAPH_METRICS } from '@/hooks/use-graph-metrics';
import type { GraphRow } from '@/lib/git-graph-lanes';
import { graphLanePastel } from '@/lib/graph-colors';

const row: GraphRow = { commitLane: 0, nodeColor: 0, segments: [] };

function nodeRadii(container: HTMLElement): string[] {
  return [...container.querySelectorAll('circle')].map((c) => c.getAttribute('r') ?? '');
}

describe('GraphGutter node', () => {
  test('keeps the same radius on a tall row (branch chips) as on a plain row', () => {
    const plain = render(
      <GraphGutter row={row} laneCount={1} height={22} authorName="Ada Lovelace" />,
    );
    const tall = render(
      <GraphGutter row={row} laneCount={1} height={80} authorName="Ada Lovelace" />,
    );
    const expected = String(GRAPH_METRICS.default.nodeRadius);
    expect(nodeRadii(plain.container).every((r) => r === expected)).toBe(true);
    expect(nodeRadii(tall.container).every((r) => r === expected)).toBe(true);
  });

  test('a distinct committer dashes the ring instead of adding a second circle', () => {
    const same = render(
      <GraphGutter row={row} laneCount={1} height={22} authorName="Ada Lovelace" />,
    );
    const distinct = render(
      <GraphGutter
        row={row}
        laneCount={1}
        height={22}
        authorName="Ada Lovelace"
        distinctCommitter
      />,
    );
    expect(nodeRadii(distinct.container)).toEqual(nodeRadii(same.container));
    expect(same.container.querySelector('circle[stroke-dasharray]')).toBeNull();
    expect(distinct.container.querySelector('circle[stroke-dasharray]')).not.toBeNull();
  });
});

describe('GraphGutter highlighted branch', () => {
  const railed: GraphRow = {
    ...row,
    segments: [{ fromLane: 0, fromY: 0.5, toLane: 0, toY: 1, color: 0 }],
  };

  test("the open thread's tip takes its chip's color; the rail keeps the lane's", () => {
    const { container } = render(
      <GraphGutter
        row={railed}
        laneCount={1}
        height={22}
        avatarUrl="https://example.com/a.png"
        highlighted
      />,
    );
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveClass(...BRANCH_HIGHLIGHT_TEXT_CLASSES.split(' '));
    expect(container.querySelector('circle[stroke="currentColor"]')).not.toBeNull();
    expect(container.querySelector('line')).toHaveAttribute('stroke', graphLanePastel(0));
  });

  test('any other node keeps its lane color', () => {
    const { container } = render(
      <GraphGutter row={railed} laneCount={1} height={22} authorName="Ada Lovelace" />,
    );
    expect(container.querySelector('[stroke="currentColor"]')).toBeNull();
    expect(container.querySelector('circle[stroke]')).toHaveAttribute('stroke', graphLanePastel(0));
  });
});

describe('GraphGutter reserved lane', () => {
  // A row above the trunk's tip: its lane 0 is reserved, the node is on lane 1.
  const aboveTrunk: GraphRow = {
    commitLane: 1,
    nodeColor: 1,
    segments: [
      { fromLane: 0, fromY: 0, toLane: 0, toY: 1, color: 0, reserved: true },
      { fromLane: 1, fromY: 0.5, toLane: 1, toY: 1, color: 1 },
    ],
  };

  test('draws nothing on the reserved lane', () => {
    const { container } = render(<GraphGutter row={aboveTrunk} laneCount={2} height={22} />);
    expect(container.querySelectorAll('line')).toHaveLength(1);
    expect(container.querySelector('line[stroke-dasharray]')).toBeNull();
  });
});

describe('GraphGutter boundary', () => {
  test('the commit a focused branch starts from is a hollow ring, with no avatar or initials', () => {
    const { container, getByTestId } = render(
      <GraphGutter
        row={row}
        laneCount={1}
        height={22}
        authorName="Ada Lovelace"
        avatarUrl="https://example.test/ada.png"
        boundary
      />,
    );
    const node = getByTestId('graph-node-boundary');
    expect(node.getAttribute('r')).toBe(String(GRAPH_METRICS.default.nodeRadius));
    expect(node.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(container.querySelector('image')).toBeNull();
    expect(container.querySelector('text')).toBeNull();
  });
});
