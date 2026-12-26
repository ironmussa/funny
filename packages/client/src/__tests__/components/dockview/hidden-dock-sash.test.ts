import { describe, expect, test } from 'bun:test';

import { createDockview, type DockviewApi } from 'dockview-react';

/**
 * A closed dock is hidden, not removed (`dock-visibility.ts`). Unpatched,
 * dockview put a hidden view's sash at the grid's left edge, enabled, on top
 * of the left sidebar's sash: dragging "the sidebar" moved the center | right
 * sash instead. `patches/dockview-core@8.11.1.patch` hides every sash that
 * does not separate two visible views.
 */
function layoutWithHiddenDock(): { api: DockviewApi; root: HTMLElement } {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const api = createDockview(root, {
    createComponent: () => ({ element: document.createElement('div'), init() {} }),
  });
  api.layout(1600, 600);
  api.addPanel({ id: 'center', component: 'c' });
  api.addEdgeGroup('left', { id: 'left-edge', initialSize: 240, collapsedSize: 0 });
  api.addPanel({
    id: 'left',
    component: 'l',
    position: { referenceGroup: 'left-edge', direction: 'within' },
  });
  api.addPanel({ id: 'right', component: 'r', position: { direction: 'right' } });
  const files = api.addPanel({
    id: 'files',
    component: 'f',
    position: { referencePanel: 'center', direction: 'right' },
  });
  files.group.api.setVisible(false);
  return { api, root };
}

/** The sashes of the inner grid's root row (center | files | right), in order. */
function gridRowSashes(root: HTMLElement): HTMLElement[] {
  const grid = root.querySelector('.dv-dockview');
  const row = grid?.querySelector('.dv-split-view-container');
  return [...(row?.querySelector(':scope > .dv-sash-container')?.children ?? [])] as HTMLElement[];
}

describe('dockview sashes beside a hidden dock', () => {
  test('a hidden dock leaves no draggable sash behind', () => {
    const { api, root } = layoutWithHiddenDock();
    const shown = gridRowSashes(root).filter((sash) => sash.style.display !== 'none');
    // Only center | right remains, at the center's right edge, not at 0.
    expect(shown).toHaveLength(1);
    expect(parseFloat(shown[0].style.left)).toBeGreaterThan(0);
    api.dispose();
    root.remove();
  });

  test('showing the dock again brings its sash back', () => {
    const { api, root } = layoutWithHiddenDock();
    api.getPanel('files')!.group.api.setVisible(true);
    const shown = gridRowSashes(root).filter((sash) => sash.style.display !== 'none');
    expect(shown).toHaveLength(2);
    api.dispose();
    root.remove();
  });
});
