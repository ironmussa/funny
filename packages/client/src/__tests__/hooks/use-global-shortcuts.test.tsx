import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { mocked } from '@funny/test-kit';
import { renderHook } from '@testing-library/react';
import type { Terminal } from '@xterm/xterm';
import type { ReactNode } from 'react';
// Window events must go through jsdom (see the helper).
import { MemoryRouter } from 'react-router-dom';

// getTerminalScope drives which project's terminal the Ctrl+` shortcut targets.
mock.module('@/hooks/use-terminal-scope', () => ({
  getTerminalScope: vi.fn(() => ({
    scopeId: 'p1',
    scratchThreadId: null,

    worktreePath: null,
  })),
  useTerminalScope: vi.fn(() => ({
    scopeId: 'p1',
    scratchThreadId: null,

    worktreePath: null,
  })),
}));

import { terminalRegistry } from '@/components/terminal/xterm-utils';
import {
  attachWorkbenchDock,
  enableWorkbench,
  isToolOpen,
  resetWorkbenchControllerForTests,
} from '@/components/workbench/workbench-controller';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { getTerminalScope } from '@/hooks/use-terminal-scope';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';
import { memoryWorkbenchDock } from '@/test-fixtures/workbench-dock';

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter>{children}</MemoryRouter>;
}

function renderShortcuts() {
  return renderHook(() => useGlobalShortcuts(vi.fn(), vi.fn(), vi.fn()), { wrapper });
}

/** Register a terminal whose only behaviour is `focus`, the one method the shortcut calls. */
function registerTerminalStub(id: string, focus: () => void) {
  const stub: Pick<Terminal, 'focus'> = { focus };
  // SAFETY: the shortcut only calls `focus()` on the registered xterm Terminal; a real one needs a DOM renderer.
  terminalRegistry.set(id, stub as Terminal);
}

function pressCtrlBacktick() {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: '`', code: 'Backquote', ctrlKey: true }),
  );
}

describe('useGlobalShortcuts — Ctrl+` focuses the terminal on open', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    terminalRegistry.clear();
    mocked(getTerminalScope).mockReturnValue({
      scopeId: 'p1',
      scratchThreadId: null,

      worktreePath: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    terminalRegistry.clear();
    useTerminalStore.setState({ tabs: [], activeTabId: null, panelVisibleByProject: {} });
  });

  test('toggling the panel open places the caret in the active terminal', () => {
    const focus = vi.fn();
    registerTerminalStub('tab-1', focus);
    useTerminalStore.setState({
      tabs: [{ id: 'tab-1', label: 'Terminal 1', cwd: '/p1', alive: true, projectId: 'p1' }],
      activeTabId: 'tab-1',
      panelVisibleByProject: { p1: false }, // hidden → Ctrl+` opens it
    });

    renderShortcuts();
    pressCtrlBacktick();

    // Panel is now open and focus is scheduled after the expand animation.
    expect(useTerminalStore.getState().panelVisibleByProject.p1).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  test('creates the first terminal in the selected thread worktree', () => {
    mocked(getTerminalScope).mockReturnValue({
      scopeId: 'p1',
      scratchThreadId: null,

      worktreePath: '/worktrees/selected-split',
    });

    renderShortcuts();
    pressCtrlBacktick();

    expect(useTerminalStore.getState().tabs).toEqual([
      expect.objectContaining({
        projectId: 'p1',
        cwd: '/worktrees/selected-split',
      }),
    ]);
  });

  test('retries focus until the xterm finishes its async (re)creation', () => {
    // Hiding the panel unmounts the dockview terminal, so on reopen the xterm is
    // recreated asynchronously and is NOT yet in the registry at toggle time.
    const focus = vi.fn();
    useTerminalStore.setState({
      tabs: [{ id: 'tab-1', label: 'Terminal 1', cwd: '/p1', alive: true, projectId: 'p1' }],
      activeTabId: 'tab-1',
      panelVisibleByProject: { p1: false },
    });

    renderShortcuts();
    pressCtrlBacktick();

    // Terminal still creating: several retry ticks pass with no focus.
    vi.advanceTimersByTime(250);
    expect(focus).not.toHaveBeenCalled();

    // xterm finishes creating and registers itself; the next retry tick focuses.
    registerTerminalStub('tab-1', focus);
    vi.advanceTimersByTime(120);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  test('cancels pending focus retries when the shortcuts hook unmounts', () => {
    const focus = vi.fn();
    useTerminalStore.setState({
      tabs: [{ id: 'tab-1', label: 'Terminal 1', cwd: '/p1', alive: true, projectId: 'p1' }],
      activeTabId: 'tab-1',
      panelVisibleByProject: { p1: false },
    });

    const { unmount } = renderShortcuts();
    pressCtrlBacktick();

    unmount();
    registerTerminalStub('tab-1', focus);
    vi.runAllTimers();

    expect(focus).not.toHaveBeenCalled();
  });

  test('stops retrying focus if the panel is hidden again before the xterm mounts', () => {
    const focus = vi.fn();
    useTerminalStore.setState({
      tabs: [{ id: 'tab-1', label: 'Terminal 1', cwd: '/p1', alive: true, projectId: 'p1' }],
      activeTabId: 'tab-1',
      panelVisibleByProject: { p1: false },
    });

    renderShortcuts();
    pressCtrlBacktick(); // opens, starts retrying
    pressCtrlBacktick(); // closes again before the terminal registered

    registerTerminalStub('tab-1', focus);
    vi.advanceTimersByTime(500);
    expect(focus).not.toHaveBeenCalled();
  });

  test('toggling the panel closed does not steal focus into the terminal', () => {
    const focus = vi.fn();
    registerTerminalStub('tab-1', focus);
    useTerminalStore.setState({
      tabs: [{ id: 'tab-1', label: 'Terminal 1', cwd: '/p1', alive: true, projectId: 'p1' }],
      activeTabId: 'tab-1',
      panelVisibleByProject: { p1: true }, // visible → Ctrl+` hides it
    });

    renderShortcuts();
    pressCtrlBacktick();

    expect(useTerminalStore.getState().panelVisibleByProject.p1).toBe(false);
    vi.advanceTimersByTime(250);
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('useGlobalShortcuts — Alt+G/F/H/M toggle the right-sidebar panels', () => {
  function pressAlt(key: string) {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true }));
  }

  beforeEach(() => {
    useUIStore.setState({
      openPanels: {},
      shareDialogOpen: false,
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    useUIStore.setState({
      openPanels: {},
      shareDialogOpen: false,
    });
  });

  test('Alt+G opens the commit/review panel, and again closes it', () => {
    renderShortcuts();

    pressAlt('g');
    expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    expect(useUIStore.getState().openPanels.right).toBe('review');

    pressAlt('g');
    expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
  });

  test('Alt+F opens the Files tab beside Changes, and closes it while it is the active tab', () => {
    resetWorkbenchControllerForTests();
    const detach = enableWorkbench(['changes', 'files']);
    attachWorkbenchDock(memoryWorkbenchDock().dock);
    renderShortcuts();
    pressAlt('g');
    pressAlt('f');
    expect(isToolOpen('files')).toBe(true);
    expect(isToolOpen('changes')).toBe(true);
    pressAlt('f');
    expect(isToolOpen('files')).toBe(false);
    expect(isToolOpen('changes')).toBe(true);
    detach();
    resetWorkbenchControllerForTests();
  });

  test('Alt+M opens the comments panel', () => {
    renderShortcuts();
    pressAlt('m');
    expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    expect(useUIStore.getState().openPanels.right).toBe('comments');
  });

  test('switching from one panel to another keeps the pane open on the new tab', () => {
    renderShortcuts();
    pressAlt('g');
    pressAlt('m');
    expect(useUIStore.getState().openPanels.right !== undefined).toBe(true);
    expect(useUIStore.getState().openPanels.right).toBe('comments');
  });

  test('Alt+H toggles the share dialog only when the share dialog is mounted', () => {
    renderShortcuts();

    // No share dialog (non-owner / scratch / no thread) → flag stays false.
    pressAlt('h');
    expect(useUIStore.getState().shareDialogOpen).toBe(false);

    // Owner thread mounts the share dialog's marker → Alt+H toggles the dialog.
    const marker = document.createElement('span');
    marker.setAttribute('data-testid', 'share-thread-available');
    document.body.appendChild(marker);

    pressAlt('h');
    expect(useUIStore.getState().shareDialogOpen).toBe(true);
    pressAlt('h');
    expect(useUIStore.getState().shareDialogOpen).toBe(false);
  });
});
