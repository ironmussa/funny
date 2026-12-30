import { describe, expect, test } from 'bun:test';

import { graphRowHeight, nodeYForRow, titleYForRow } from '@/components/commit-graph/graph-entry';
import { GRAPH_REF_CHIP_GAP_PX } from '@/components/commit-graph/GraphRefChips';
import { CHIP_SIZE_PX } from '@/stores/settings-store';

describe('CHIP_SIZE_PX', () => {
  // Regression: the chips kept one size from Default up, so at Large the titles
  // and buttons around them grew and the chips' icons looked too small.
  test('grows with the font size setting', () => {
    const { small, default: normal, large, 'extra-large': extraLarge } = CHIP_SIZE_PX;
    const inOrder = [small, normal, large, extraLarge];
    for (let i = 1; i < inOrder.length; i += 1) {
      expect(inOrder[i].font).toBeGreaterThan(inOrder[i - 1].font);
      expect(inOrder[i].icon).toBeGreaterThan(inOrder[i - 1].icon);
      expect(inOrder[i].height).toBeGreaterThanOrEqual(inOrder[i - 1].height);
    }
  });

  // At Large the chips were once 18px tall and looked bulky beside their rows.
  test('keeps the Large chips compact', () => {
    expect(CHIP_SIZE_PX.large.height).toBeLessThan(18);
  });
});

describe('the History graph at each font size setting', () => {
  const refs = ['a', 'b', 'c'].map((name) => ({ name, kind: 'local' as const }));

  for (const [size, { height }] of Object.entries(CHIP_SIZE_PX)) {
    test(`${size}: the node is at the first chip's center and the title is under the last`, () => {
      for (const count of [1, 3]) {
        const entry = { refs: refs.slice(0, count), headBranch: null };
        const rowHeight = graphRowHeight(entry, height);
        const nodeY = nodeYForRow(entry, rowHeight, height);
        const chipsTop = nodeY - height / 2;
        const chipsBottom = chipsTop + count * height + (count - 1) * GRAPH_REF_CHIP_GAP_PX;
        const titleTop = titleYForRow(entry, rowHeight, height) - 8;
        expect(chipsTop).toBeGreaterThanOrEqual(0);
        expect(titleTop).toBe(chipsBottom + 6);
        expect(titleTop + 16).toBeLessThanOrEqual(rowHeight);
      }
    });
  }
});
