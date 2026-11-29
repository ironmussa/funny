import { describe, expect, test } from 'bun:test';

import { Orientation, type SerializedDockview } from 'dockview-react';

import { withLeftCollapsingFully } from '@/components/dockview/layout-storage';

const layout = (left?: { collapsedSize?: number }): SerializedDockview => {
  const base: SerializedDockview = {
    grid: {
      root: { type: 'branch', data: [] },
      height: 800,
      width: 1200,
      orientation: Orientation.HORIZONTAL,
    },
    panels: {},
  };
  if (left) base.edgeGroups = { left: { size: 240, visible: true, collapsed: true, ...left } };
  return base;
};

describe('withLeftCollapsingFully', () => {
  // Regression (openspec `composed-views`): a layout saved with the old 40px
  // rail left an empty strip beside the global sidebar in views with no navigator.
  test('a layout saved with the old 40px rail collapses the left group to nothing', () => {
    const fixed = withLeftCollapsingFully(layout({ collapsedSize: 40 }));
    expect(fixed.edgeGroups?.left?.collapsedSize).toBe(0);
    expect(fixed.edgeGroups?.left?.size).toBe(240);
  });

  test('leaves a layout with no left group, or already collapsing to 0, as it is', () => {
    const none = layout();
    expect(withLeftCollapsingFully(none)).toBe(none);
    const done = layout({ collapsedSize: 0 });
    expect(withLeftCollapsingFully(done)).toBe(done);
  });
});
