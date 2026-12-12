import { afterEach, describe, expect, test } from 'bun:test';

import { createDockview, type DockviewApi } from 'dockview-react';

import { hideDock } from '@/components/dockview/dock-visibility';
import {
  copyRootAppearance,
  dockPanelBack,
  floatDockPanel,
  isPopoutDockId,
  popOutDockPanel,
  syncPopoutHeaders,
} from '@/components/dockview/popout-dock';

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

/** center | browser, with the review tabs on the right; `browserWithReview` puts the browser in the review group. */
function layout({ browserWithReview = false } = {}): DockviewApi {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const api = createDockview(root, {
    createComponent: () => ({ element: document.createElement('div'), init() {} }),
  });
  api.layout(1600, 600);
  api.addPanel({ id: 'center', component: 'c' });
  api.addPanel({ id: 'right:changes', component: 'r', position: { direction: 'right' } });
  api.addPanel({
    id: 'browser',
    component: 'b',
    position: browserWithReview
      ? { referencePanel: 'right:changes', direction: 'within' }
      : { referencePanel: 'center', direction: 'right' },
  });
  cleanup = () => {
    api.dispose();
    root.remove();
  };
  return api;
}

const locationOf = (api: DockviewApi, id: string) => api.getPanel(id)!.group.api.location.type;

describe('dock popout', () => {
  test('only the browser and the workbench tool tabs can leave the main window', () => {
    expect(
      ['browser', 'tool:desktop', 'tool:files', 'tool:lanes', 'tool:changes'].every(isPopoutDockId),
    ).toBe(true);
    expect(['center', 'left', 'bottom:t1', 'tool:terminal:t1'].some(isPopoutDockId)).toBe(false);
  });

  test('a dock taken out of the grid goes back beside the tabs it shared a group with', async () => {
    const api = layout({ browserWithReview: true });
    // happy-dom opens no real window: a blocked popout, which dockview turns
    // into a floating group. The dock still leaves the grid.
    await popOutDockPanel(api, 'browser').catch(() => false);
    const browser = api.getPanel('browser')!;
    if (locationOf(api, 'browser') === 'grid') api.addFloatingGroup(browser);
    expect(locationOf(api, 'browser')).not.toBe('grid');

    dockPanelBack(api, 'browser');

    expect(locationOf(api, 'browser')).toBe('grid');
    expect(api.getPanel('browser')!.group).toBe(api.getPanel('right:changes')!.group);
  });

  test('a floated dock leaves the grid and goes back to the group it left', () => {
    const api = layout({ browserWithReview: true });

    floatDockPanel(api, 'browser');
    expect(locationOf(api, 'browser')).toBe('floating');

    dockPanelBack(api, 'browser');
    expect(locationOf(api, 'browser')).toBe('grid');
    expect(api.getPanel('browser')!.group).toBe(api.getPanel('right:changes')!.group);
  });

  test('a dock that was alone goes back in its own group beside the center', () => {
    const api = layout();
    const browser = api.getPanel('browser')!;
    api.addFloatingGroup(browser);

    dockPanelBack(api, 'browser');

    expect(locationOf(api, 'browser')).toBe('grid');
    const group = api.getPanel('browser')!.group;
    expect(group).not.toBe(api.getPanel('center')!.group);
    expect(group).not.toBe(api.getPanel('right:changes')!.group);
  });

  test('hiding a dock that is out of the grid closes its panel', () => {
    const api = layout();
    api.addFloatingGroup(api.getPanel('browser')!);
    const suppressed = new Set<string>();

    hideDock(api, (id) => id === 'browser', suppressed);

    expect(api.getPanel('browser')).toBeUndefined();
    expect(suppressed.has('browser')).toBe(true);
  });

  test('the popout window gets the theme class and variables of the main one', () => {
    const from = document.implementation.createHTMLDocument('main');
    from.documentElement.className = 'dark font-size-lg';
    from.documentElement.setAttribute('style', '--code-font-size: 14px');
    const to = document.implementation.createHTMLDocument('popout');

    copyRootAppearance(from, to);

    expect(to.documentElement.className).toBe('dark font-size-lg');
    expect(to.documentElement.getAttribute('style')).toBe('--code-font-size: 14px');
  });
});

describe('syncPopoutHeaders', () => {
  /** A stub group: its panels' ids, where it is, and whether its tab strip is hidden. */
  const group = (ids: string[], location: 'grid' | 'popout' | 'floating', hidden = false) => ({
    panels: ids.map((id) => ({ id })),
    api: { location: { type: location } },
    header: { hidden },
  });

  test('a dock in its own window hides its tab strip; in the layout or floating it shows it', () => {
    const popout = group(['browser'], 'popout');
    const back = group(['tool:files'], 'grid', true);
    const floating = group(['tool:lanes'], 'floating', true);
    const mixed = group(['browser', 'center'], 'popout');
    const center = group(['center'], 'grid', true);
    syncPopoutHeaders({ groups: [popout, back, floating, mixed, center] });
    expect(popout.header.hidden).toBe(true);
    expect(back.header.hidden).toBe(false);
    expect(floating.header.hidden).toBe(false);
    // Groups that hold more than docks keep what the layout decided.
    expect(mixed.header.hidden).toBe(false);
    expect(center.header.hidden).toBe(true);
  });
});
