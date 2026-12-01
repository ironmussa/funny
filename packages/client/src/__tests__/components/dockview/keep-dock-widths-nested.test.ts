import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { createDockview, type DockviewApi } from 'dockview-react';

import { keepDockWidthsOnGridResize } from '@/components/dockview/use-keep-dock-widths';

/**
 * The grid of the threads view with the terminal open and a side dock
 * (files) opened once beside the center: the center sits in a row with the
 * dock, above the terminal, so a `setSize` on the center alone cannot change
 * its column. Resizing the left sidebar must still leave the right pane at
 * its width, whether the dock is hidden or shown.
 */
function threadsLayout(): { api: DockviewApi; root: HTMLElement } {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const api = createDockview(root, {
    createComponent: () => ({ element: document.createElement('div'), init() {} }),
  });
  api.layout(1600, 800);
  api.addPanel({ id: 'center', component: 'c' });
  api.addEdgeGroup('left', { id: 'left-edge', initialSize: 240, collapsedSize: 0 });
  api.addPanel({
    id: 'left',
    component: 'l',
    position: { referenceGroup: 'left-edge', direction: 'within' },
  });
  api.addPanel({
    id: 'bottom:1',
    component: 't',
    position: { referencePanel: 'center', direction: 'below' },
  });
  api.addPanel({ id: 'right:changes', component: 'r', position: { direction: 'right' } });
  api.addPanel({
    id: 'files',
    component: 'f',
    position: { referencePanel: 'center', direction: 'right' },
  });
  return { api, root };
}

/**
 * happy-dom lays nothing out: derive a box from the `left` / `width` dockview
 * writes on each view container, which is what the hook reads.
 */
function layoutBox(element: Element): DOMRect {
  let left = 0;
  let width = 0;
  for (let el: Element | null = element; el; el = el.parentElement) {
    const style = el instanceof HTMLElement ? el.style : undefined;
    if (!width && style?.width) width = parseFloat(style.width);
    if (style?.left) left += parseFloat(style.left);
  }
  return DOMRect.fromRect({ x: left, y: 0, width, height: 0 });
}

const realRect = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return layoutBox(this);
  };
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = realRect;
});

const width = (api: DockviewApi, panelId: string) => api.getPanel(panelId)!.group.width;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What changes the grid's width: the left sidebar, or the whole layout (the app's sidebar, the window). */
const causes = {
  'left sidebar': (api: DockviewApi, delta: number) =>
    api.getEdgeGroup('left')!.setSize({ width: 240 + delta }),
  'layout width': (api: DockviewApi, delta: number) => api.layout(1600 - delta, 800),
};

describe('keepDockWidthsOnGridResize', () => {
  for (const [cause, resize] of Object.entries(causes)) {
    for (const filesShown of [false, true]) {
      for (const delta of [100, -100]) {
        test(`${cause} takes ${delta}px, files ${filesShown ? 'shown' : 'hidden'}`, async () => {
          const { api, root } = threadsLayout();
          if (!filesShown) api.getPanel('files')!.group.api.setVisible(false);
          const subscription = keepDockWidthsOnGridResize(api);
          await flush();
          const right = width(api, 'right:changes');
          const files = width(api, 'files');

          resize(api, delta);
          await flush();

          expect(width(api, 'right:changes')).toBe(right);
          expect(width(api, 'files')).toBe(files);
          subscription?.dispose();
          api.dispose();
          root.remove();
        });
      }
    }
  }
});
