/**
 * Thread-bound browser sessions in the panel store: the panel shares a
 * thread's session with its agent, detaches (never closes) it when the panel
 * closes or the user switches threads, and attaches when the agent opens one.
 */

import { beforeEach, describe, expect, test, vi, type Mock, mock } from 'bun:test';

import { waitFor } from '@funny/test-kit';

interface BrowserPanelMocks {
  open: Mock<(...args: any[]) => any>;
  close: Mock<(...args: any[]) => any>;
  navigate: Mock<(...args: any[]) => any>;
  input: Mock<(...args: any[]) => any>;
}

const mocks = ((): BrowserPanelMocks => ({
  open: vi.fn(),
  close: vi.fn(),
  navigate: vi.fn(),
  input: vi.fn(),
}))();

mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: {
    open: mocks.open,
    close: mocks.close,
    navigate: mocks.navigate,
    input: mocks.input,
  },
}));
mock.module('@/lib/browser-session-frames', () => ({ clearLatestFrame: vi.fn() }));

import { useBrowserPanelStore } from '@/stores/browser-panel-store';

const store = () => useBrowserPanelStore.getState();

describe('browser panel thread sessions', () => {
  beforeEach(() => {
    store().reset();
    mocks.open.mockReset();
    mocks.navigate.mockClear();
    mocks.close.mockClear();
    mocks.input.mockClear();
  });

  // The panel follows the grid selection too, where the URL names no thread.
  test('opening a URL on the followed thread uses the thread session id', async () => {
    useBrowserPanelStore.setState({ panelThreadId: 't1' });
    await store().openBrowserSession('https://example.com');
    expect(store().sessionId).toBe('thread:t1');
    expect(store().sessionThreadId).toBe('t1');
    expect(mocks.open).toHaveBeenCalledWith('thread:t1', 'https://example.com');
  });

  test.each(['spawning', 'attaching', 'disconnected', 'too-many-sessions'] as const)(
    'Go reopens the same session while %s instead of only navigating',
    async (sessionStatus) => {
      useBrowserPanelStore.setState({
        sessionId: 'thread:t1',
        sessionThreadId: 't1',
        sessionStatus,
      });
      await store().openBrowserSession('https://example.com/retry');
      expect(mocks.open).toHaveBeenCalledWith('thread:t1', 'https://example.com/retry');
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(store().sessionStatus).toBe('spawning');
      store().setSessionStatus('ready');
      await store().openBrowserSession('https://example.com/next');
      expect(mocks.navigate).toHaveBeenCalledWith('thread:t1', 'https://example.com/next');
      expect(store().sessionStatus).toBe('ready');
    },
  );

  test('a failed open leaves spawning and Go can retry', async () => {
    useBrowserPanelStore.setState({ panelThreadId: 't1' });
    mocks.open.mockImplementationOnce(() => {
      throw new Error('Connection unavailable');
    });
    await store().openBrowserSession('https://example.com');
    expect(store().sessionStatus).toBe('disconnected');
    expect(store().sessionError).toBe('Connection unavailable');
    await store().openBrowserSession('https://example.com');
    expect(store().sessionStatus).toBe('spawning');
    expect(store().sessionError).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });

  test('attaching probes the thread session without claiming it is spawning', async () => {
    await store().attachThreadSession('t1');
    expect(store().sessionId).toBe('thread:t1');
    expect(store().sessionStatus).toBe('attaching');
    expect(mocks.open).toHaveBeenCalledWith('thread:t1', '');
  });

  test('a failed attach leaves spawning', async () => {
    mocks.open.mockImplementationOnce(() => {
      throw new Error('Connection unavailable');
    });
    await store().attachThreadSession('t1');
    expect(store().sessionStatus).toBe('disconnected');
    expect(store().sessionError).toBe('Connection unavailable');
  });

  test('opening a URL outside a thread uses a panel-owned id', async () => {
    await store().openBrowserSession('https://example.com');
    expect(store().sessionId).not.toMatch(/^thread:/);
    expect(store().sessionThreadId).toBeNull();
  });

  test('closing the panel detaches a thread session instead of closing it', async () => {
    useBrowserPanelStore.setState({ panelThreadId: 't1' });
    useBrowserPanelStore.setState({ open: true });
    await store().openBrowserSession('https://example.com');
    store().closePanel();
    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith('thread:t1', 'detach'));
  });

  test('closing the panel closes a panel-owned session', async () => {
    useBrowserPanelStore.setState({ open: true });
    await store().openBrowserSession('https://example.com');
    const id = store().sessionId;
    store().closePanel();
    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith(id, 'user', expect.any(String)));
  });

  test('switching to a thread with the panel open detaches the old session and probes the new one', async () => {
    store().syncActiveThread('t2');
    store().togglePanel();
    // The panel stays open: switching attaches the new thread's session.
    store().syncActiveThread('t1');
    await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t1', ''));
    store().syncActiveThread('t2');
    await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t2', ''));
    expect(mocks.close).toHaveBeenCalledWith('thread:t1', 'detach');
    expect(store().open).toBe(true);
    expect(store().sessionId).toBe('thread:t2');
  });

  test('the panel stays open or closed across threads; only its session changes', async () => {
    store().syncActiveThread('t1');
    store().togglePanel();
    expect(store().open).toBe(true);

    store().syncActiveThread('t2');
    expect(store().open).toBe(true);
    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith('thread:t1', 'detach'));
    await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t2', ''));

    store().closePanel();
    store().syncActiveThread('t1');
    expect(store().open).toBe(false);
    store().syncActiveThread('t2');
    expect(store().open).toBe(false);
  });

  test('views without a thread share the same open state', () => {
    store().syncActiveThread(null);
    store().togglePanel();
    store().syncActiveThread('t1');
    expect(store().open).toBe(true);
    store().syncActiveThread(null);
    expect(store().open).toBe(true);
  });

  test('an agent opening its browser opens the panel, which then stays open', async () => {
    store().syncActiveThread('t1');
    store().handleAgentOpened('thread:t1', 't1', 't1');
    expect(store().open).toBe(true);
    store().syncActiveThread('t2');
    expect(store().open).toBe(true);
  });

  test('not_found clears an attach attempt', async () => {
    useBrowserPanelStore.setState({ open: true });
    await store().attachThreadSession('t2');
    store().handleSessionNotFound('thread:t2');
    expect(store().sessionId).toBeNull();
    expect(store().sessionStatus).toBe('idle');
  });

  test('agent-opened on the active thread opens the panel and attaches', async () => {
    store().handleAgentOpened('thread:t1', 't1', 't1');
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith('thread:t1', ''));
    expect(store().open).toBe(true);
    expect(store().sessionId).toBe('thread:t1');
  });

  test('agent-opened on another thread is ignored', () => {
    store().handleAgentOpened('thread:t1', 't1', 't9');
    expect(store().open).toBe(false);
    expect(store().sessionId).toBeNull();
  });

  test('viewport updates only apply to the current session', async () => {
    await store().attachThreadSession('t1');
    store().setSessionViewport('thread:other', 800, 600);
    expect(store().viewport).toEqual({ width: 1920, height: 1080 });
    store().setSessionViewport('thread:t1', 800, 600);
    expect(store().viewport).toEqual({ width: 800, height: 600 });
  });

  test('ending and clearing the profile send explicit close reasons', async () => {
    await store().attachThreadSession('t1');
    await store().endBrowserSession();
    expect(mocks.close).toHaveBeenCalledWith('thread:t1', 'user', expect.any(String));
    await store().clearBrowserProfile();
    expect(mocks.close).toHaveBeenLastCalledWith('browser-profile', 'clear-profile');
  });

  test('controller and dialog updates only apply to the current session', async () => {
    await store().attachThreadSession('t1');
    expect(store().controller).toBe('agent');
    store().setSessionController('thread:other', 'user');
    store().setSessionDialog('thread:other', { type: 'alert', message: 'x' });
    expect(store().controller).toBe('agent');
    expect(store().dialog).toBeNull();
    store().setSessionController('thread:t1', 'user');
    store().setSessionDialog('thread:t1', { type: 'confirm', message: 'Sure?' });
    expect(store().controller).toBe('user');
    expect(store().dialog).toEqual({ type: 'confirm', message: 'Sure?' });
  });

  test('taking over and handing back send control inputs', async () => {
    await store().attachThreadSession('t1');
    await store().setUserControl(true);
    expect(mocks.input).toHaveBeenLastCalledWith('thread:t1', { kind: 'takeControl' });
    await store().setUserControl(false);
    expect(mocks.input).toHaveBeenLastCalledWith('thread:t1', { kind: 'releaseControl' });
  });

  test('answering a dialog sends the answer and clears it', async () => {
    await store().attachThreadSession('t1');
    store().setSessionDialog('thread:t1', { type: 'prompt', message: 'Name?' });
    await store().answerDialog(true, 'Ada');
    expect(mocks.input).toHaveBeenCalledWith('thread:t1', {
      kind: 'dialog',
      accept: true,
      promptText: 'Ada',
    });
    expect(store().dialog).toBeNull();
  });

  test('a session that becomes ready clears the error of an earlier failed open', () => {
    useBrowserPanelStore.setState({ sessionId: 'thread:t1', sessionThreadId: 't1' });
    store().setSessionStatus('disconnected', "Could not install agent-browser's Chrome");
    expect(store().sessionError).toContain('Could not install');
    store().setSessionStatus('ready', null);
    expect(store().sessionError).toBeNull();
  });

  test('switching sessions resets controller and dialog', async () => {
    await store().attachThreadSession('t1');
    store().setSessionController('thread:t1', 'user');
    store().setSessionDialog('thread:t1', { type: 'alert', message: 'Hi' });
    await store().attachThreadSession('t2');
    expect(store().controller).toBe('agent');
    expect(store().dialog).toBeNull();
  });
  test('handing back resets tools and preserves drafts', async () => {
    await store().attachThreadSession('t1');
    store().setSessionStatus('ready');
    store().setSessionController('thread:t1', 'user');
    store().addAnnotation({
      kind: 'draw',
      strokes: [],
      aspect: 1,
      dataUrl: 'draft',
      color: '#ff0000',
      note: 'Keep this',
    });
    store().setTool('draw');
    store().toggleInspectActive();
    const drafts = store().annotations;
    await store().setUserControl(false);
    expect(store().tool).toBe('browse');
    expect(store().inspectActive).toBe(false);
    expect(store().annotations).toEqual(drafts);
    store().setSessionController('thread:t1', 'agent');
    store().setSessionController('thread:t1', 'user');
  });

  test('remote control changes reset tools, unrelated updates do not', async () => {
    await store().attachThreadSession('t1');
    store().setSessionStatus('ready');
    store().setSessionController('thread:t1', 'user');
    store().setTool('draw');
    store().setSessionController('thread:other', 'agent');
    expect(store().tool).toBe('draw');
    store().setSessionController('thread:t1', 'agent');
    expect(store().tool).toBe('browse');
  });
  describe('Reconnect after the realtime connection dropped', () => {
    const failAttach = async () => {
      store().syncActiveThread('t1');
      mocks.open.mockImplementationOnce(() => {
        throw new Error('Browser connection unavailable. Reconnect and try Go again.');
      });
      store().togglePanel();
      await waitFor(() => expect(store().sessionStatus).toBe('disconnected'));
      // The attach never had a URL: the old button reopened `loadedUrl` and did nothing.
      expect(store().loadedUrl).toBeNull();
    };

    test('re-attaches the thread session instead of needing a loaded URL', async () => {
      await failAttach();
      store().reconnectBrowserSession();
      expect(store().sessionStatus).toBe('attaching');
      expect(store().sessionError).toBeNull();
      await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t1', ''));
    });

    test('runs on its own once the connection is back', async () => {
      const { retryDisconnectedThreadSession } =
        await import('@/hooks/dispatch-browser-session-events');
      await failAttach();
      mocks.open.mockClear();
      retryDisconnectedThreadSession();
      await waitFor(() => expect(mocks.open).toHaveBeenCalledWith('thread:t1', ''));
    });

    test('leaves a live session alone', async () => {
      store().syncActiveThread('t1');
      store().togglePanel();
      store().setSessionStatus('ready');
      mocks.open.mockClear();
      store().reconnectBrowserSession();
      expect(mocks.open).not.toHaveBeenCalled();
    });
  });

  describe('showThreadBrowser (sidebar browser icon)', () => {
    test('on another thread, the panel opens and shows that thread once it is active', async () => {
      store().syncActiveThread('t2');
      store().showThreadBrowser('t1');
      expect(store().open).toBe(true);

      store().syncActiveThread('t1');
      expect(store().open).toBe(true);
      await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t1', ''));
    });

    test('on the thread the panel follows, it opens the panel at once', async () => {
      store().syncActiveThread('t1');
      store().showThreadBrowser('t1');
      expect(store().open).toBe(true);
      await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith('thread:t1', ''));
    });

    test('leaves an open panel open', () => {
      store().syncActiveThread('t1');
      store().togglePanel();
      store().showThreadBrowser('t1');
      expect(store().open).toBe(true);
    });
  });
  describe('a thread created from the compose view', () => {
    test('keeps the browser open that the compose view had open', () => {
      store().syncActiveThread(null);
      store().togglePanel();
      store().syncActiveThread('t-new');
      expect(store().open).toBe(true);
    });

    test('leaves it closed when the compose view had it closed', () => {
      store().syncActiveThread(null);
      store().syncActiveThread('t-new');
      expect(store().open).toBe(false);
    });
  });
});
