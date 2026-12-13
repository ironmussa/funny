import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: { open: vi.fn(), close: vi.fn(), navigate: vi.fn(), input: vi.fn() },
}));
mock.module('@/lib/browser-session-frames', () => ({ clearLatestFrame: vi.fn() }));

import { act, renderHook } from '@testing-library/react';

import { useBrowserTabSync } from '@/components/workbench/use-browser-tab-sync';
import {
  attachWorkbenchDock,
  closeTool,
  enableWorkbench,
  isToolOpen,
  openTool,
  resetWorkbenchControllerForTests,
} from '@/components/workbench/workbench-controller';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { memoryWorkbenchDock } from '@/test-fixtures/workbench-dock';

describe('useBrowserTabSync (unified-tool-workbench)', () => {
  beforeEach(() => {
    resetWorkbenchControllerForTests();
    enableWorkbench(['browser', 'changes']);
    attachWorkbenchDock(memoryWorkbenchDock().dock);
    useBrowserPanelStore.setState({ open: false, panelThreadId: null, sessionId: null });
  });

  test('the panel opening (the agent, a thread row) opens the one browser tab', () => {
    renderHook(() => useBrowserTabSync());
    act(() => useBrowserPanelStore.setState({ open: true }));
    expect(isToolOpen('browser')).toBe(true);
    act(() => useBrowserPanelStore.setState({ open: false }));
    expect(isToolOpen('browser')).toBe(false);
  });

  test('closing the tab closes the panel, and opening it opens the panel', () => {
    renderHook(() => useBrowserTabSync());
    act(() => openTool('browser'));
    expect(useBrowserPanelStore.getState().open).toBe(true);
    act(() => closeTool('browser'));
    expect(useBrowserPanelStore.getState().open).toBe(false);
  });
});
