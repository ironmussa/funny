import { describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { BRANCH_HIGHLIGHT_TEXT_CLASSES } from '@/components/BranchBadge';
import {
  GRAPH_REF_CHIP_GAP_PX,
  GRAPH_REF_CHIP_HEIGHT_PX,
} from '@/components/commit-graph/GraphRefChips';
import { RefLeaderLine } from '@/components/commit-graph/RefLeaderLine';
import { branchColor } from '@/lib/graph-colors';
import type { FoldedRef } from '@/lib/graph-refs';

const refs: FoldedRef[] = ['master', 'feat/a', 'feat/b'].map((name) => ({
  kind: 'local',
  name,
  isCurrent: name === 'master',
}));

function renderLine(threadBranch: string | null) {
  return render(
    <RefLeaderLine
      graphRow={{ commitLane: 0, nodeColor: 0, segments: [] }}
      refs={refs}
      threadBranch={threadBranch}
      graphScrollLeft={0}
      graphViewportWidth={64}
      y={12}
      color="blue"
    />,
  );
}

describe('RefLeaderLine', () => {
  test.each([
    ['feat/a', 1],
    ['feat/b', 2],
  ])('connects the arrowhead of %s, chip %i of its commit, to the line', (branch, index) => {
    const { container } = renderLine(branch);

    const elbow = screen.getByTestId('graph-thread-branch-elbow');
    const chipY = 12 + index * (GRAPH_REF_CHIP_HEIGHT_PX + GRAPH_REF_CHIP_GAP_PX);
    // From the first chip's line, down to the thread's chip, ending at the arrowhead's base.
    expect(elbow.getAttribute('d')).toBe(`M76 12 V${chipY - 3} Q76 ${chipY} 79 ${chipY} H80`);
    // The arrow is one piece: its elbow has the arrowhead's color.
    expect(elbow).toHaveAttribute('stroke', 'currentColor');
    const svg = container.querySelector('svg');
    expect(svg).toHaveClass(...BRANCH_HIGHLIGHT_TEXT_CLASSES.split(' '));
    expect(svg?.style.getPropertyValue('--branch-color')).toBe(branchColor(branch));
    // The first chip keeps its own line, whole, in the lane's color.
    expect(container.querySelector('line')).toHaveAttribute('x2', '88');
    expect(container.querySelector('line')).toHaveAttribute('stroke', 'blue');
  });

  test("the line to the first chip takes the arrow's color only when the thread is on it", () => {
    const { container, unmount } = renderLine('master');
    expect(container.querySelector('line')).toHaveAttribute('stroke', 'currentColor');
    unmount();
    expect(renderLine(null).container.querySelector('line')).toHaveAttribute('stroke', 'blue');
  });

  test.each(['master', null, 'elsewhere'])('draws no elbow when the thread is on %p', (branch) => {
    renderLine(branch);

    expect(screen.queryByTestId('graph-thread-branch-elbow')).toBeNull();
  });
});
