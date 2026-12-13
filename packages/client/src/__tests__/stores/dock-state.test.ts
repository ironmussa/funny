import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: { open: vi.fn(), close: vi.fn(), navigate: vi.fn(), input: vi.fn() },
}));
mock.module('@/lib/browser-session-frames', () => ({ clearLatestFrame: vi.fn() }));

import {
  attachWorkbenchDock,
  enableWorkbench,
  resetWorkbenchControllerForTests,
} from '@/components/workbench/workbench-controller';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { closeDock, isDockOpen, openDock, openDocks } from '@/stores/dock-state';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';
import { memoryWorkbenchDock } from '@/test-fixtures/workbench-dock';

const p1 = { projectId: 'p1' };
const p2 = { projectId: 'p2' };

describe('dock state (unified-tool-workbench)', () => {
  beforeEach(() => {
    resetWorkbenchControllerForTests();
    enableWorkbench([
      'changes',
      'prs',
      'files',
      'browser',
      'desktop',
      'lanes',
      'comments',
      'activity',
    ]);
    attachWorkbenchDock(memoryWorkbenchDock().dock);
    useUIStore.setState({ openPanels: {}, testRunnerOpen: false });
    useTerminalStore.setState({ tabs: [], panelVisibleByProject: {} });
    useBrowserPanelStore.setState({ open: false });
  });

  test('workbench tools open side by side, each closed on its own', () => {
    openDock('changes', p1);
    openDock('files', p1);
    openDock('lanes', p1);
    expect(openDocks(p1)).toEqual(['changes', 'files', 'lanes']);
    closeDock('files', p1);
    expect(isDockOpen('files', p1)).toBe(false);
    expect(openDocks(p1)).toEqual(['changes', 'lanes']);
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

  test('the tests keep their own state, beside the workbench tools', () => {
    openDock('desktop', p1);
    openDock('browser', p1);
    openDock('tests', p1);
    // Catalog order.
    expect(openDocks(p1)).toEqual(['browser', 'desktop', 'tests']);
    closeDock('browser', p1);
    closeDock('tests', p1);
    expect(openDocks(p1)).toEqual(['desktop']);
  });
});
