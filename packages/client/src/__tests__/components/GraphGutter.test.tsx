import { describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';

import { GRAPH_NODE_RADIUS, GraphGutter } from '@/components/commit-graph/GraphGutter';
import type { GraphRow } from '@/lib/git-graph-lanes';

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
    const expected = String(GRAPH_NODE_RADIUS);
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

describe('GraphGutter "Uncommitted changes" line', () => {
  // A row above the trunk's tip: its lane 0 is reserved, the node is on lane 1.
  const aboveTrunk: GraphRow = {
    commitLane: 1,
    nodeColor: 1,
    segments: [
      { fromLane: 0, fromY: 0, toLane: 0, toY: 1, color: 0, reserved: true },
      { fromLane: 1, fromY: 0.5, toLane: 1, toY: 1, color: 1 },
    ],
  };

  test('draws nothing on the reserved lane while the tree is clean', () => {
    const { container } = render(<GraphGutter row={aboveTrunk} laneCount={2} height={22} />);
    expect(container.querySelectorAll('line')).toHaveLength(1);
    expect(container.querySelector('line[stroke-dasharray]')).toBeNull();
  });

  test('draws the row its part of the line, dashed', () => {
    const { container } = render(
      <GraphGutter
        row={aboveTrunk}
        laneCount={2}
        height={22}
        wipSegment={{ fromLane: 0, fromY: 0, toLane: 0, toY: 1, color: 0 }}
      />,
    );
    const dashed = [...container.querySelectorAll('line[stroke-dasharray]')];
    expect(dashed).toHaveLength(1);
    expect(dashed[0].getAttribute('x1')).toBe('8');
    expect(dashed[0].getAttribute('x2')).toBe('8');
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
    expect(node.getAttribute('r')).toBe(String(GRAPH_NODE_RADIUS));
    expect(node.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(container.querySelector('image')).toBeNull();
    expect(container.querySelector('text')).toBeNull();
  });
});
