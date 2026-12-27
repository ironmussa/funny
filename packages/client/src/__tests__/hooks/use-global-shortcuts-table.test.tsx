import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { ThreadWithMessages } from '@funny/shared';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

// Window events must go through jsdom (see the helper).

const { mockNavigate } = (() => ({ mockNavigate: vi.fn() }))();

const actualReactRouterDom = { ...(await import('react-router-dom')) };
mock.module('react-router-dom', () => {
  const actual = actualReactRouterDom;
  return { ...actual, useNavigate: () => mockNavigate };
});

import { takePendingGridOpen } from '@/components/live-columns/grid-thread-opener';
import { buildThreadWithMessages, withThreadIndex } from '@/data/threads/testing';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { setThreadRoute } from '@/lib/thread-focus';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useProjectStore } from '@/stores/project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

function renderShortcuts(route = '/') {
  const toggleCommandPalette = vi.fn();
  const toggleFileSearch = vi.fn();
  const toggleTextSearch = vi.fn();
  renderHook(() => useGlobalShortcuts(toggleCommandPalette, toggleFileSearch, toggleTextSearch), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
    ),
  });
  return { toggleCommandPalette, toggleFileSearch, toggleTextSearch };
}

function press(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { cancelable: true, bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function thread(id: string, projectId: string, extra: Partial<ThreadWithMessages> = {}) {
  return buildThreadWithMessages({ id, projectId, createdAt: '2026-01-01T00:00:00Z', ...extra });
}

describe('useGlobalShortcuts — shortcut table precedence and actions', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    useThreadStore.setState(
      withThreadIndex({
        activeThread: null,
        selectedThreadId: null,
        threadsById: {},
        threadIdsByProject: {},
      }),
    );
    useProjectStore.setState({ selectedProjectId: null });
    useThreadHistoryStore.getState().clear();
    useUIStore.setState({ keyboardShortcutsOpen: false });
    useUIStore.getState().closeSettings();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    setThreadRoute({ threadId: null, grid: false });
  });

  test('Ctrl+K and Ctrl+Shift+P toggle the command palette (not file search)', () => {
    const { toggleCommandPalette, toggleFileSearch } = renderShortcuts();

    const k = press({ key: 'k', ctrlKey: true });
    const shiftP = press({ key: 'P', ctrlKey: true, shiftKey: true });

    expect(k.defaultPrevented).toBe(true);
    expect(shiftP.defaultPrevented).toBe(true);
    expect(toggleCommandPalette).toHaveBeenCalledTimes(2);
    expect(toggleFileSearch).not.toHaveBeenCalled();
  });

  test('Ctrl+P toggles file search', () => {
    const { toggleCommandPalette, toggleFileSearch } = renderShortcuts();
    const e = press({ key: 'p', ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(toggleFileSearch).toHaveBeenCalledTimes(1);
    expect(toggleCommandPalette).not.toHaveBeenCalled();
  });

  test('Ctrl+Alt+K matches nothing', () => {
    const { toggleCommandPalette } = renderShortcuts();
    const e = press({ key: 'k', ctrlKey: true, altKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(toggleCommandPalette).not.toHaveBeenCalled();
  });

  test('"?" opens the shortcuts dialog, but not while typing in an input', () => {
    renderShortcuts();

    const input = document.createElement('input');
    document.body.appendChild(input);
    const typed = press({ key: '?', shiftKey: true }, input);
    expect(typed.defaultPrevented).toBe(false);
    expect(useUIStore.getState().keyboardShortcutsOpen).toBe(false);

    const e = press({ key: '?', shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useUIStore.getState().keyboardShortcutsOpen).toBe(true);
  });

  test('Alt+ArrowLeft / Alt+ArrowRight walk thread history', () => {
    const history = useThreadHistoryStore.getState();
    history.pushThread({ threadId: 't1', projectId: 'p1' });
    history.pushThread({ threadId: 's1', projectId: '', isScratch: true });
    renderShortcuts();

    const back = press({ key: 'ArrowLeft', altKey: true });
    expect(back.defaultPrevented).toBe(true);
    expect(mockNavigate).toHaveBeenLastCalledWith('/threads');
    expect(takePendingGridOpen()).toBe('t1');

    press({ key: 'ArrowRight', altKey: true });
    expect(mockNavigate).toHaveBeenLastCalledWith('/threads');
    expect(takePendingGridOpen()).toBe('s1');

    // Nothing further forward → not consumed.
    const noop = press({ key: 'ArrowRight', altKey: true });
    expect(noop.defaultPrevented).toBe(false);
    expect(mockNavigate).toHaveBeenCalledTimes(2);
  });

  test('Alt+arrows walk from the prompt, but move the caret by a word on macOS', () => {
    const history = useThreadHistoryStore.getState();
    history.pushThread({ threadId: 't1', projectId: 'p1' });
    history.pushThread({ threadId: 't2', projectId: 'p1' });
    renderShortcuts();
    const input = document.createElement('textarea');
    document.body.appendChild(input);
    const platform = vi.spyOn(navigator, 'platform', 'get');

    try {
      platform.mockReturnValue('MacIntel');
      expect(press({ key: 'ArrowLeft', altKey: true }, input).defaultPrevented).toBe(false);
      expect(mockNavigate).not.toHaveBeenCalled();

      platform.mockReturnValue('Linux x86_64');
      expect(press({ key: 'ArrowLeft', altKey: true }, input).defaultPrevented).toBe(true);
      expect(takePendingGridOpen()).toBe('t1');
    } finally {
      platform.mockRestore();
    }
  });

  test('Alt+] / Alt+[ cycle visible project threads, even from an input', () => {
    useThreadStore.setState(
      withThreadIndex({
        threadsById: {
          a: thread('a', 'p1', { createdAt: '2026-01-03T00:00:00Z' }),
          b: thread('b', 'p1', { createdAt: '2026-01-02T00:00:00Z' }),
          c: thread('c', 'p1', { createdAt: '2026-01-01T00:00:00Z', pinned: true }),
          z: thread('z', 'p1', { archived: true }),
        },
        threadIdsByProject: { p1: ['a', 'b', 'c', 'z'] },
      }),
    );
    useProjectStore.setState({ selectedProjectId: 'p1' });
    setThreadRoute({ threadId: 'a', grid: false });
    renderShortcuts();

    // Visible order: c (pinned), a, b.
    const input = document.createElement('input');
    document.body.appendChild(input);
    const next = press({ key: ']', altKey: true }, input);
    expect(next.defaultPrevented).toBe(true);
    expect(mockNavigate).toHaveBeenLastCalledWith('/threads');
    expect(takePendingGridOpen()).toBe('b');

    press({ key: '[', altKey: true });
    expect(mockNavigate).toHaveBeenLastCalledWith('/threads');
    expect(takePendingGridOpen()).toBe('c');
  });

  test('Alt+] is not consumed when the project has fewer than two threads', () => {
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { a: thread('a', 'p1') },
        threadIdsByProject: { p1: ['a'] },
      }),
    );
    useProjectStore.setState({ selectedProjectId: 'p1' });
    renderShortcuts();

    const e = press({ key: ']', altKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  test('Ctrl+, opens the settings dialog on the active project, without navigating', () => {
    renderShortcuts();
    press({ key: ',', ctrlKey: true });
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().activeSettingsPage).toBe('general');

    useThreadStore.setState(withThreadIndex({ threadsById: { t1: thread('t1', 'p9') } }));
    setThreadRoute({ threadId: 't1', grid: false });
    press({ key: ',', ctrlKey: true });
    expect(useProjectStore.getState().selectedProjectId).toBe('p9');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  test('a scratch thread (projectId "") falls back to the selected project', () => {
    // The API sends `''` for a scratch thread's project; it must count as none.
    const scratch = thread('s1', '', { isScratch: true });
    useThreadStore.setState(withThreadIndex({ threadsById: { s1: scratch } }));
    setThreadRoute({ threadId: 's1', grid: false });
    useProjectStore.setState({ selectedProjectId: 'p2' });
    renderShortcuts();

    press({ key: ',', ctrlKey: true });
    expect(useProjectStore.getState().selectedProjectId).toBe('p2');
    expect(useUIStore.getState().settingsOpen).toBe(true);
  });

  test('Alt+N starts a new thread only when a project is active', () => {
    renderShortcuts();
    const none = press({ key: 'n', altKey: true });
    expect(none.defaultPrevented).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();

    useProjectStore.setState({ selectedProjectId: 'p2' });
    const e = press({ key: 'N', altKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useUIStore.getState().newThreadProjectId).toBe('p2');
    expect(mockNavigate).toHaveBeenLastCalledWith('/projects/p2');
  });

  test('Alt+S starts a new scratch thread', () => {
    renderShortcuts();
    const e = press({ key: 's', altKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useUIStore.getState().newThreadIsScratch).toBe(true);
    expect(mockNavigate).toHaveBeenLastCalledWith('/scratch/new');
  });

  test('Alt+Shift+G does not toggle the review panel', () => {
    useUIStore.setState({ openPanels: {} });
    renderShortcuts();
    const e = press({ key: 'G', altKey: true, shiftKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(useUIStore.getState().openPanels.right !== undefined).toBe(false);
  });

  test('Ctrl+Shift+L toggles the thread search popup without navigating', () => {
    useUIStore.setState({ threadSearchOpen: false, textSearchOpen: true });
    renderShortcuts();
    const e = press({ key: 'L', ctrlKey: true, shiftKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(useUIStore.getState().threadSearchOpen).toBe(true);
    // The search overlays are exclusive.
    expect(useUIStore.getState().textSearchOpen).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();

    press({ key: 'l', ctrlKey: true, shiftKey: true });
    expect(useUIStore.getState().threadSearchOpen).toBe(false);
  });

  test('Ctrl+B hides and shows the left pane, and Ctrl+Alt+B leaves it alone', () => {
    useNavigatorStore.getState().setHidden(false);
    renderShortcuts();
    expect(press({ key: 'b', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(useNavigatorStore.getState().hidden).toBe(true);
    press({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true });
    expect(useNavigatorStore.getState().hidden).toBe(true);
    press({ key: 'b', ctrlKey: true });
    expect(useNavigatorStore.getState().hidden).toBe(false);
  });

  test('Ctrl+B changes nothing in a view with no left pane', () => {
    useNavigatorStore.getState().setHidden(false);
    renderShortcuts('/kanban');
    press({ key: 'b', ctrlKey: true });
    expect(useNavigatorStore.getState().hidden).toBe(false);
  });

  test('Ctrl+Shift+F toggles text search', () => {
    const { toggleTextSearch } = renderShortcuts();
    press({ key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true });
    expect(toggleTextSearch).toHaveBeenCalledTimes(1);
  });
});
