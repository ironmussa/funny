/**
 * The Desktop dock: the empty state, the agent's actions and last capture, the
 * live view's status messages, and its toolbar (stop / start, copy the frame,
 * attach it to the open thread's composer).
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { mockT } from '../helpers/mock-i18n';

const toast = { success: vi.fn(), error: vi.fn() };
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({ toast }));

const setPaused = vi.fn();
const setSource = vi.fn();
const pickWindow = vi.fn();
type Source = 'screen' | 'window';
type Sandbox = 'loading' | 'available' | 'captures' | 'none' | 'unreachable' | null;
function control(allowed: boolean, paused: boolean, source: Source = 'screen') {
  return { allowed, paused, setPaused, source, setSource, pickWindow, sandbox: null as Sandbox };
}
let stream = control(false, false);
const useDesktopStream = vi.fn((_sandboxThreadId: string | null) => stream);
mock.module('@/hooks/use-desktop-stream', () => ({ useDesktopStream }));

const capture = vi.fn();
const copy = vi.fn();
mock.module('@/lib/desktop-frame-capture', () => ({
  captureLiveFrame: capture,
  copyPngToClipboard: copy,
}));

import { DesktopPane } from '@/components/DesktopPane';
import { seedThreadIndex } from '@/data/threads/testing';
import { onComposerFile } from '@/lib/composer-attachments';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const PNG = new Blob(['png'], { type: 'image/png' });
const frame = { src: 'blob:frame', seq: 1, width: 960, height: 600, at: 1 };

async function renderPane(threadId: string | null = 't1') {
  const view = renderWithProviders(<DesktopPane />, { threadId });
  await flushAsyncUpdates();
  return view;
}

function showLive(over: Partial<ReturnType<typeof useDesktopPanelStore.getState>['stream']> = {}) {
  stream = control(true, false);
  useDesktopPanelStore.setState({ stream: { state: 'live', frame, video: null, ...over } });
}

describe('DesktopPane', () => {
  beforeEach(() => {
    stream = control(false, false);
    setPaused.mockClear();
    setSource.mockClear();
    pickWindow.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    capture.mockReset();
    copy.mockReset();
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    useDesktopPanelStore.setState({
      byThread: {},
      usedBy: {},
      stream: { state: 'stopped', frame: null, video: null },
      streamNotes: [],
      streamSource: 'screen',
    });
  });

  afterEach(() => vi.restoreAllMocks());

  test('with nothing to show, it says so', async () => {
    await renderPane();
    expect(screen.getByTestId('desktop-pane-empty')).toBeInTheDocument();
  });

  test('lists the agent’s actions newest first, with the failed one marked', async () => {
    const store = useDesktopPanelStore.getState();
    store.applyAction({
      threadId: 't1',
      seq: 1,
      tool: 'act',
      label: 'click 7',
      app: 'calc',
      ok: true,
      at: 1,
    });
    store.applyAction({
      threadId: 't1',
      seq: 2,
      tool: 'act',
      label: 'click 8',
      ok: false,
      error: 'stale ref',
      at: 2,
    });
    await renderPane();
    const rows = screen.getByTestId('desktop-pane-actions').querySelectorAll('li');
    expect([...rows].map((row) => row.getAttribute('data-testid'))).toEqual([
      'desktop-action-2',
      'desktop-action-1',
    ]);
    expect(screen.getByTestId('desktop-action-2').className).toContain('text-destructive');
    expect(screen.getByTestId('desktop-action-2').textContent).toContain('stale ref');
    expect(screen.getByTestId('desktop-action-1').textContent).toContain('calc');
    // With the live view off and no capture yet, it says when the screen shows.
    expect(screen.getByTestId('desktop-pane-no-frame')).toBeInTheDocument();
  });

  test('without the live view, it shows the last capture, or why there is none', async () => {
    useDesktopPanelStore
      .getState()
      .applyFrame({ threadId: 't1', seq: 1, path: '/tmp/a.png', at: 1 });
    const { unmount } = await renderPane();
    expect(screen.getByTestId('desktop-pane-frame')).toBeInTheDocument();
    unmount();

    act(() =>
      useDesktopPanelStore
        .getState()
        .applyFrame({ threadId: 't1', seq: 2, unavailable: 'consent denied', at: 2 }),
    );
    await renderPane();
    expect(screen.getByTestId('desktop-pane-no-frame').textContent).toBe('consent denied');
  });

  test('the activity list shows starts, stops and captures among the actions, newest first', async () => {
    const store = useDesktopPanelStore.getState();
    store.applyAction({ threadId: 't1', seq: 1, tool: 'act', label: 'click 7', ok: true, at: 100 });
    store.applyFrame({ threadId: 't1', seq: 1, path: '/tmp/a.png', at: 100 });
    useDesktopPanelStore.setState({
      streamNotes: [
        { id: 'live-started-200', kind: 'live-started', at: 200, detail: 'window' },
        { id: 'live-stopped-300', kind: 'live-stopped', at: 300, detail: 'Paused' },
      ],
    });
    await renderPane();
    const rows = [...screen.getByTestId('desktop-pane-actions').children].map((row) =>
      row.getAttribute('data-testid'),
    );
    expect(rows).toEqual([
      'desktop-note-live-stopped-300',
      'desktop-note-live-started-200',
      'desktop-note-capture-1',
      'desktop-action-1',
    ]);
    expect(screen.getByTestId('desktop-note-live-started-200').textContent).toContain('one window');
    expect(screen.getByTestId('desktop-note-live-stopped-300').textContent).toContain('Paused');
    expect(screen.getByTestId('desktop-note-capture-1').textContent).toContain('Screen captured');
  });

  describe('live view', () => {
    const status = () => screen.getByTestId('desktop-pane-live-status').textContent;

    test('says why no screen shows: starting, consent, stopped with its reason', async () => {
      showLive({ state: 'starting', frame: null });
      const first = await renderPane();
      expect(status()).toContain('Starting');
      first.unmount();

      showLive({ state: 'consent', frame: null });
      const second = await renderPane();
      expect(status()).toContain('Allow screen sharing');
      second.unmount();

      showLive({ state: 'stopped', frame: null, reason: 'screen sharing was refused' });
      await renderPane();
      expect(status()).toBe('screen sharing was refused');
    });

    test('while it is off, the screen is the capture after the agent’s last action', async () => {
      showLive();
      stream = control(true, true);
      const first = await renderPane();
      expect(screen.queryByTestId('desktop-pane-live-frame')).toBeNull();
      // No capture to cover: nothing could pass for a live screen.
      expect(screen.queryByTestId('desktop-pane-stopped')).toBeNull();
      first.unmount();

      useDesktopPanelStore
        .getState()
        .applyFrame({ threadId: 't1', seq: 1, path: '/tmp/a.png', at: 1 });
      await renderPane();
      expect(screen.getByTestId('desktop-pane-frame')).toBeInTheDocument();
      expect(screen.getByTestId('desktop-pane-live-toggle')).toBeInTheDocument();
      // The still capture says the live view is stopped, and starts it from there.
      expect(screen.getByTestId('desktop-pane-stopped').textContent).toContain('Live view stopped');
      fireEvent.click(screen.getByTestId('desktop-pane-stopped-start'));
      expect(setPaused).toHaveBeenCalledWith(false);
    });

    test('off with no capture: a centered status with Start, no toolbar', async () => {
      stream = control(true, true);
      const first = await renderPane();
      const off = screen.getByTestId('desktop-pane-off');
      expect(off.textContent).toContain('Live view is off');
      expect(screen.queryByTestId('desktop-pane-toolbar')).toBeNull();
      expect(screen.queryByTestId('desktop-pane-actions')).toBeNull();
      fireEvent.click(screen.getByTestId('desktop-pane-live-toggle'));
      expect(setPaused).toHaveBeenCalledWith(false);
      first.unmount();

      // With activity, the status sits above the list.
      useDesktopPanelStore
        .getState()
        .applyAction({ threadId: 't1', seq: 1, tool: 'act', label: 'click 7', ok: true, at: 1 });
      await renderPane();
      expect(screen.getByTestId('desktop-pane-off')).toBeInTheDocument();
      expect(screen.getByTestId('desktop-action-1')).toBeInTheDocument();
      expect(screen.queryByTestId('desktop-pane-toolbar')).toBeNull();
    });

    test('shows the JPEG frame, or the canvas of a video stream', async () => {
      showLive();
      const first = await renderPane();
      expect(screen.getByTestId('desktop-pane-live-frame').getAttribute('src')).toBe('blob:frame');
      first.unmount();

      showLive({ frame: null, video: { width: 1280, height: 800 } });
      await renderPane();
      const canvas = screen.getByTestId('desktop-pane-live-video');
      expect(canvas.getAttribute('width')).toBe('1280');
      expect(canvas.getAttribute('height')).toBe('800');
    });

    test('the stop button stops the live view, and starts it again when stopped', async () => {
      showLive();
      const first = await renderPane();
      fireEvent.click(screen.getByTestId('desktop-pane-live-toggle'));
      expect(setPaused).toHaveBeenCalledWith(true);
      first.unmount();

      stream = control(true, true);
      await renderPane();
      fireEvent.click(screen.getByTestId('desktop-pane-live-toggle'));
      expect(setPaused).toHaveBeenCalledWith(false);
    });

    test('the start / stop button says what it does', async () => {
      stream = control(true, true);
      const first = await renderPane();
      expect(screen.getByTestId('desktop-pane-live-toggle').textContent).toContain('Start');
      first.unmount();

      showLive();
      await renderPane();
      expect(screen.getByTestId('desktop-pane-live-toggle').textContent).toContain('Stop');
    });

    test('one window: the source shows it, and a running window stream can pick another', async () => {
      showLive();
      const first = await renderPane();
      expect(screen.getByTestId('desktop-pane-live-source').textContent).toContain('Whole screen');
      expect(screen.queryByTestId('desktop-pane-live-pick-window')).toBeNull();
      first.unmount();

      showLive();
      stream = control(true, false, 'window');
      const second = await renderPane();
      expect(screen.getByTestId('desktop-pane-live-source').textContent).toContain('One window');
      fireEvent.click(screen.getByTestId('desktop-pane-live-pick-window'));
      expect(pickWindow).toHaveBeenCalledTimes(1);
      second.unmount();

      // Stopped, there is no window to replace.
      stream = control(true, true, 'window');
      await renderPane();
      expect(screen.queryByTestId('desktop-pane-live-pick-window')).toBeNull();
    });

    test('waiting for a window says how to pick it', async () => {
      showLive({ state: 'consent', frame: null });
      stream = control(true, false, 'window');
      useDesktopPanelStore.setState({ streamSource: 'window' });
      await renderPane();
      expect(status()).toContain('Pick the window');
    });

    test('the frame tools are off until a frame shows', async () => {
      showLive({ state: 'starting', frame: null });
      await renderPane();
      for (const id of ['copy-frame', 'attach-frame', 'fullscreen']) {
        expect(screen.getByTestId(`desktop-pane-${id}`)).toBeDisabled();
      }
      expect(screen.getByTestId('desktop-pane-live-toggle')).not.toBeDisabled();
    });

    test('copies the frame to the clipboard, and says when it cannot', async () => {
      showLive();
      await renderPane();
      capture.mockResolvedValue(PNG);
      copy.mockResolvedValue(true);
      fireEvent.click(screen.getByTestId('desktop-pane-copy-frame'));
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      expect(copy).toHaveBeenCalledWith(PNG);

      copy.mockResolvedValue(false);
      fireEvent.click(screen.getByTestId('desktop-pane-copy-frame'));
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

      capture.mockResolvedValue(null);
      fireEvent.click(screen.getByTestId('desktop-pane-copy-frame'));
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    });

    test('attaches the frame to the open thread’s composer as a PNG file', async () => {
      showLive();
      await renderPane();
      capture.mockResolvedValue(PNG);
      const received: File[] = [];
      const off = onComposerFile('t1', (file) => void received.push(file));
      fireEvent.click(screen.getByTestId('desktop-pane-attach-frame'));
      await waitFor(() => expect(received).toHaveLength(1));
      expect(received[0]!.type).toBe('image/png');
      expect(received[0]!.name).toMatch(/^desktop-\d+\.png$/);
      expect(toast.success).toHaveBeenCalledTimes(1);
      off();

      // With no composer of that thread mounted, it says so instead of losing the frame silently.
      fireEvent.click(screen.getByTestId('desktop-pane-attach-frame'));
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    });

    test('attaching needs an open thread', async () => {
      showLive();
      await renderPane(null);
      expect(screen.getByTestId('desktop-pane-attach-frame')).toBeDisabled();
      expect(screen.getByTestId('desktop-pane-copy-frame')).not.toBeDisabled();
    });
  });

  describe('of a sandbox thread', () => {
    beforeEach(() => {
      const thread = (id: string, runtime: string) => ({ id, projectId: 'p1', runtime }) as never;
      seedThreadIndex({
        threadsById: { t1: thread('t1', 'sandbox'), t2: thread('t2', 'local') },
        threadIdsByProject: { p1: ['t1', 't2'] },
      });
    });

    test('asks for the desktop of that sandbox, and of the user’s own for a local thread', async () => {
      const first = await renderPane('t1');
      expect(useDesktopStream).toHaveBeenLastCalledWith('t1');
      first.unmount();
      await renderPane('t2');
      expect(useDesktopStream).toHaveBeenLastCalledWith(null);
    });

    test('offers no window to choose and never calls it the user’s screen', async () => {
      stream = { ...control(true, true), sandbox: 'available' };
      await renderPane();
      const off = screen.getByTestId('desktop-pane-off');
      expect(off.textContent).toContain('the sandbox’s screen');
      expect(off.textContent).not.toContain('your screen');
      expect(screen.queryByTestId('desktop-pane-live-source')).toBeNull();
    });

    test.each(['none', 'unreachable'] as const)('says when it is %s', async (sandbox) => {
      stream = { ...control(false, true), sandbox };
      await renderPane();
      expect(screen.getByTestId(`desktop-pane-sandbox-${sandbox}`)).toBeInTheDocument();
      expect(screen.queryByTestId('desktop-pane-live-toggle')).toBeNull();
    });

    test('without live video it says so, and shows the last capture', async () => {
      stream = { ...control(false, true), sandbox: 'captures' };
      const empty = await renderPane();
      expect(screen.getByTestId('desktop-pane-empty').textContent).toContain('Live video is not');
      empty.unmount();
      useDesktopPanelStore
        .getState()
        .applyAction({ threadId: 't1', seq: 1, tool: 'act', label: 'click 7', ok: true, at: 1 });
      await renderPane();
      expect(screen.getByTestId('desktop-pane-captures')).toBeInTheDocument();
      expect(screen.queryByTestId('desktop-pane-live-toggle')).toBeNull();
    });

    test('asleep after some activity, the list stays and says the desktop is not available', async () => {
      stream = { ...control(false, true), sandbox: 'unreachable' };
      useDesktopPanelStore
        .getState()
        .applyAction({ threadId: 't1', seq: 1, tool: 'act', label: 'click 7', ok: true, at: 1 });
      await renderPane();
      expect(screen.getByTestId('desktop-pane-sandbox-off')).toBeInTheDocument();
      expect(screen.getByTestId('desktop-action-1')).toBeInTheDocument();
    });
  });
});
