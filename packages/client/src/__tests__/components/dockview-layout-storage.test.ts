import { describe, expect, test } from 'bun:test';

import { Orientation, type SerializedDockview, createDockview } from 'dockview-react';

import {
  restoreStoredLayout,
  withLeftCollapsingFully,
  withoutPopouts,
} from '@/components/dockview/layout-storage';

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

describe('withoutPopouts', () => {
  // Regression: a dock opened in its own window was saved as a popout group;
  // on reload the browser blocked the window and the restore failed.
  test('drops the popout groups of a saved layout', () => {
    const saved = { ...layout(), popoutGroups: [] as never[] };
    saved.popoutGroups = [{ data: { id: 'g', views: ['browser'] } }] as never;
    expect(withoutPopouts(saved).popoutGroups).toBeUndefined();
  });

  test('leaves a layout with no popout groups as it is', () => {
    const none = layout();
    expect(withoutPopouts(none)).toBe(none);
  });
});

describe('restoreStoredLayout', () => {
  // Regression: a refused restore left the left edge group in place, and the
  // default layout built next threw "edge group already exists at position 'left'".
  test('a refused restore leaves no edge group behind', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const make = () =>
      createDockview(root, {
        createComponent: () => ({ element: document.createElement('div'), init() {} }),
      });
    const source = make();
    source.layout(1200, 800);
    source.addPanel({ id: 'center', component: 'c' });
    source.addEdgeGroup('left', { id: 'left-edge', initialSize: 240, collapsedSize: 0 });
    source.addPanel({
      id: 'left',
      component: 'l',
      position: { referenceGroup: 'left-edge', direction: 'within' },
    });
    localStorage.setItem('test.layout', JSON.stringify(source.toJSON()));
    source.dispose();

    const api = make();
    api.layout(1200, 800);
    expect(restoreStoredLayout(api, 'test.layout', () => false)).toBe(false);
    expect(api.getEdgeGroup('left')).toBeUndefined();
    expect(() =>
      api.addEdgeGroup('left', { id: 'left-edge', initialSize: 240, collapsedSize: 0 }),
    ).not.toThrow();
    expect(localStorage.getItem('test.layout')).toBeNull();
    api.dispose();
    root.remove();
  });
});
