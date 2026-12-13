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

/** center | files, with Changes on the right; `browserWithReview` puts Files in the Changes group. */
function layout({ browserWithReview = false } = {}): DockviewApi {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const api = createDockview(root, {
    createComponent: () => ({ element: document.createElement('div'), init() {} }),
  });
  api.layout(1600, 600);
  api.addPanel({ id: 'center', component: 'c' });
  api.addPanel({ id: 'tool:changes', component: 'r', position: { direction: 'right' } });
  api.addPanel({
    id: 'tool:files',
    component: 'b',
    position: browserWithReview
      ? { referencePanel: 'tool:changes', direction: 'within' }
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
  test('only the workbench tool tabs can leave the main window', () => {
    expect(
      ['tool:browser', 'tool:desktop', 'tool:files', 'tool:lanes', 'tool:changes'].every(
        isPopoutDockId,
      ),
    ).toBe(true);
    expect(
      ['center', 'left', 'browser', 'bottom:t1', 'tool:terminal:t1'].some(isPopoutDockId),
    ).toBe(false);
  });

  test('a dock taken out of the grid goes back beside the tabs it shared a group with', async () => {
    const api = layout({ browserWithReview: true });
    // happy-dom opens no real window: a blocked popout, which dockview turns
    // into a floating group. The dock still leaves the grid.
    await popOutDockPanel(api, 'tool:files').catch(() => false);
    const browser = api.getPanel('tool:files')!;
    if (locationOf(api, 'tool:files') === 'grid') api.addFloatingGroup(browser);
    expect(locationOf(api, 'tool:files')).not.toBe('grid');

    dockPanelBack(api, 'tool:files');

    expect(locationOf(api, 'tool:files')).toBe('grid');
    expect(api.getPanel('tool:files')!.group).toBe(api.getPanel('tool:changes')!.group);
  });

  test('a floated dock leaves the grid and goes back to the group it left', () => {
    const api = layout({ browserWithReview: true });

    floatDockPanel(api, 'tool:files');
    expect(locationOf(api, 'tool:files')).toBe('floating');

    dockPanelBack(api, 'tool:files');
    expect(locationOf(api, 'tool:files')).toBe('grid');
    expect(api.getPanel('tool:files')!.group).toBe(api.getPanel('tool:changes')!.group);
  });

  test('a dock that was alone goes back in its own group beside the center', () => {
    const api = layout();
    const browser = api.getPanel('tool:files')!;
    api.addFloatingGroup(browser);

    dockPanelBack(api, 'tool:files');

    expect(locationOf(api, 'tool:files')).toBe('grid');
    const group = api.getPanel('tool:files')!.group;
    expect(group).not.toBe(api.getPanel('center')!.group);
    expect(group).not.toBe(api.getPanel('tool:changes')!.group);
  });

  test('hiding a dock that is out of the grid closes its panel', () => {
    const api = layout();
    api.addFloatingGroup(api.getPanel('tool:files')!);
    const suppressed = new Set<string>();

    hideDock(api, (id) => id === 'tool:files', suppressed);

    expect(api.getPanel('tool:files')).toBeUndefined();
    expect(suppressed.has('tool:files')).toBe(true);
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
    const popout = group(['tool:browser'], 'popout');
    const back = group(['tool:files'], 'grid', true);
    const floating = group(['tool:lanes'], 'floating', true);
    const mixed = group(['tool:files', 'center'], 'popout');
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
