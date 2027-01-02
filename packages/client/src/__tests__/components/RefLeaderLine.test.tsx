import { afterEach, describe, expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { BRANCH_HIGHLIGHT_TEXT_CLASSES } from '@/components/BranchBadge';
import {
  GRAPH_REF_CHIP_GAP_PX,
  THREAD_BRANCH_MARKER_GAP_PX,
  THREAD_BRANCH_MARKER_WIDTH_PX,
} from '@/components/commit-graph/GraphRefChips';
import { RefLeaderLine, ThreadBranchLine } from '@/components/commit-graph/RefLeaderLine';
import { GRAPH_METRICS } from '@/hooks/use-graph-metrics';
import type { FoldedRef } from '@/lib/graph-refs';
import { CHIP_SIZE_PX, ROOT_FONT_SIZE_PX, useSettingsStore } from '@/stores/settings-store';

const refs: FoldedRef[] = ['master', 'feat/a', 'feat/b'].map((name) => ({
  kind: 'local',
  name,
  isCurrent: name === 'master',
}));

function renderLine(threadBranch: string | null) {
  const line = {
    graphRow: { commitLane: 0, nodeColor: 0, segments: [] },
    refs,
    threadBranch,
    graphScrollLeft: 0,
    graphViewportWidth: 64,
    y: 12,
  };
  return render(
    <>
      <RefLeaderLine {...line} color="blue" />
      <ThreadBranchLine {...line} rowTop={0} rowHeight={90} />
    </>,
  );
}

describe('RefLeaderLine', () => {
  test.each([
    ['feat/a', 1],
    ['feat/b', 2],
  ])('connects the arrowhead of %s, chip %i of its commit, to the line', (branch, index) => {
    const { container } = renderLine(branch);

    const elbow = screen.getByTestId('graph-thread-branch-elbow');
    const chipY = 12 + index * (CHIP_SIZE_PX.default.height + GRAPH_REF_CHIP_GAP_PX);
    // From the upper edge of the first chip's line, which it covers, down to the thread's chip, ending at the arrowhead's base.
    expect(elbow.getAttribute('d')).toBe(
      `M74.5 11.2 V${chipY - 2.5} Q74.5 ${chipY} 77 ${chipY} H77`,
    );
    // The arrow is one piece: its elbow has the arrowhead's color.
    expect(elbow).toHaveAttribute('stroke', 'currentColor');
    const svg = elbow.closest('svg');
    expect(svg).toHaveClass(...BRANCH_HIGHLIGHT_TEXT_CLASSES.split(' '));
    // The first chip keeps its own line, whole, in the lane's color.
    expect(container.querySelector('line')).toHaveAttribute('x2', '85');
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

// Regression: the lines assumed 1rem = 16px, so at another font size they ran
// into the avatar and stopped short of the arrowhead.
describe('the thread line at each font size setting', () => {
  const initial = useSettingsStore.getState().fontSize;
  afterEach(() => useSettingsStore.setState({ fontSize: initial }));

  test.each(['small', 'default', 'large', 'extra-large'] as const)(
    '%s: starts at the node ring and ends at the arrowhead',
    (fontSize) => {
      useSettingsStore.setState({ fontSize });
      const { container } = renderLine('master');
      const line = container.querySelector('line');
      const rem = ROOT_FONT_SIZE_PX[fontSize];
      const { laneWidth, nodeRadius } = GRAPH_METRICS[fontSize];
      // The row's pl-3, then the first lane's center and the node's radius.
      expect(Number(line?.getAttribute('x1'))).toBe(0.75 * rem + laneWidth / 2 + nodeRadius);
      // The chips start after pl-3, the lanes (64), gap-2 and pl-1.
      const arrowheadBase =
        1.5 * rem + 64 - THREAD_BRANCH_MARKER_GAP_PX - THREAD_BRANCH_MARKER_WIDTH_PX;
      expect(Number(line?.getAttribute('x2'))).toBe(arrowheadBase + 1);
    },
  );

  test('the node grows with the text and stays inside its lane', () => {
    const { small, default: normal, large, 'extra-large': extraLarge } = GRAPH_METRICS;
    expect(large.nodeRadius).toBeGreaterThan(normal.nodeRadius);
    expect(extraLarge.nodeRadius).toBeGreaterThan(large.nodeRadius);
    for (const { nodeRadius, laneWidth } of [small, normal, large, extraLarge]) {
      expect(2 * nodeRadius + 2).toBeLessThan(laneWidth);
    }
  });
});

test('no thread line goes over an avatar that sits at the elbow of scrolled lanes', () => {
  render(
    <ThreadBranchLine
      graphRow={{ commitLane: 5, nodeColor: 0, segments: [] }}
      refs={refs}
      threadBranch="feat/a"
      graphScrollLeft={24}
      graphViewportWidth={64}
      y={12}
      rowTop={0}
      rowHeight={90}
    />,
  );
  const nodeBottom = 12 + GRAPH_METRICS.default.nodeRadius;
  expect(screen.getByTestId('graph-thread-branch-elbow').getAttribute('d')).toStartWith(
    `M74.5 ${nodeBottom} V`,
  );
});
