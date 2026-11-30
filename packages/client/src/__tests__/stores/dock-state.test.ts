import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: { open: vi.fn(), close: vi.fn(), navigate: vi.fn(), input: vi.fn() },
}));
mock.module('@/lib/browser-session-frames', () => ({ clearLatestFrame: vi.fn() }));

import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { closeDock, isDockOpen, openDock, openDocks } from '@/stores/dock-state';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';

const p1 = { projectId: 'p1' };
const p2 = { projectId: 'p2' };

describe('dock state adapters', () => {
  beforeEach(() => {
    useUIStore.setState({ openPanels: {}, testRunnerOpen: false });
    useTerminalStore.setState({ tabs: [], panelVisibleByProject: {} });
    useBrowserPanelStore.setState({ open: false });
    useDesktopPanelStore.setState({ open: false });
    useFilesPanelStore.setState({ open: false });
    useLanesPanelStore.setState({ open: false });
  });

  test('right panels share one slot', () => {
    openDock('review', p1);
    expect(isDockOpen('review', p1)).toBe(true);
    openDock('comments', p1);
    expect(isDockOpen('review', p1)).toBe(false);
    expect(isDockOpen('comments', p1)).toBe(true);
    closeDock('review', p1); // not the open one: nothing happens
    expect(isDockOpen('comments', p1)).toBe(true);
    closeDock('comments', p1);
    expect(useUIStore.getState().openPanels.right).toBeUndefined();
  });

  test('the files are their own dock, open beside the right panel', () => {
    openDock('review', p1);
    openDock('files', p1);
    expect(isDockOpen('review', p1)).toBe(true);
    expect(isDockOpen('files', p1)).toBe(true);
    expect(openDocks(p1)).toEqual(['review', 'files']);
    closeDock('files', p1);
    expect(isDockOpen('files', p1)).toBe(false);
    expect(isDockOpen('review', p1)).toBe(true);
  });

  test('the factory lanes are their own dock, open beside the review panel', () => {
    openDock('review', p1);
    openDock('lanes', p1);
    expect(isDockOpen('review', p1)).toBe(true);
    expect(isDockOpen('lanes', p1)).toBe(true);
    expect(openDocks(p1)).toEqual(['review', 'lanes']);
    closeDock('lanes', p1);
    expect(isDockOpen('lanes', p1)).toBe(false);
    expect(useUIStore.getState().openPanels.right).toBe('review');
  });

  test('the terminal is per project and restoring never starts a shell', () => {
    openDock('terminal', p1);
    expect(isDockOpen('terminal', p1)).toBe(false); // no tab yet
    useTerminalStore.setState({
      tabs: [{ id: 't1', label: 'T', cwd: '/', alive: true, projectId: 'p1' }],
    });
    openDock('terminal', p1);
    expect(isDockOpen('terminal', p1)).toBe(true);
    expect(isDockOpen('terminal', p2)).toBe(false);
    closeDock('terminal', p1);
    expect(isDockOpen('terminal', p1)).toBe(false);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
  });

  test('the browser and the tests', () => {
    openDock('browser', p1);
    openDock('tests', p1);
    expect(openDocks(p1)).toEqual(['tests', 'browser']);
    closeDock('browser', p1);
    closeDock('tests', p1);
    expect(openDocks(p1)).toEqual([]);
  });

  test('the desktop is its own dock: it opens beside a right panel, not in its slot', () => {
    openDock('review', p1);
    openDock('desktop', p1);
    expect(isDockOpen('review', p1)).toBe(true);
    expect(isDockOpen('desktop', p1)).toBe(true);
    expect(openDocks(p1)).toEqual(['review', 'desktop']);
    closeDock('desktop', p1);
    expect(openDocks(p1)).toEqual(['review']);
  });
});
