import { afterEach, describe, expect, setSystemTime, test, vi, mock } from 'bun:test';

const clientCalls = (() => ({ close: vi.fn(), open: vi.fn() }))();
mock.module('@/lib/browser-session-client', () => ({ browserSessionClient: clientCalls }));

import {
  dispatchBrowserSessionEvent,
  recoverBrowserPanelSession,
} from '@/hooks/dispatch-browser-session-events';
import { useBrowserLiveThreadsStore } from '@/stores/browser-live-threads-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

const SESSION = 'thread:t1';
// Some tests replace this action; `reset()` restores state, not actions.
const realAttachThreadSession = useBrowserPanelStore.getState().attachThreadSession;

function attachingTo(sessionId: string, fields: { url?: string; loadedUrl?: string | null } = {}) {
  useBrowserPanelStore.setState({
    sessionId,
    sessionStatus: 'spawning',
    url: fields.url ?? '',
    loadedUrl: fields.loadedUrl ?? null,
  });
}

afterEach(() => {
  useBrowserPanelStore.setState({ attachThreadSession: realAttachThreadSession });
  useBrowserPanelStore.getState().reset();
  useBrowserLiveThreadsStore.setState({ byThread: {} });
});

describe('browser-session:ready', () => {
  test('marks the attached session ready right away', () => {
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:ready', {
      sessionId: SESSION,
      url: 'https://example.com/',
      viewport: { width: 1280, height: 720 },
    });
    // Synchronous on purpose: no `import()` hop that could reach another store copy.
    const s = useBrowserPanelStore.getState();
    expect(s.sessionStatus).toBe('ready');
    expect(s.viewport).toEqual({ width: 1280, height: 720 });
  });

  test("shows the session's page, replacing a stale URL from before the attach", () => {
    attachingTo(SESSION, { url: 'http://localhost:5173', loadedUrl: 'http://localhost:5173' });
    dispatchBrowserSessionEvent('browser-session:ready', {
      sessionId: SESSION,
      url: 'https://example.com/',
    });
    const s = useBrowserPanelStore.getState();
    expect(s.url).toBe('https://example.com/');
    expect(s.loadedUrl).toBe('https://example.com/');
  });

  test('marks the thread as having a live browser when the ready carries no threadId', () => {
    // browser.v1 `ready` has no threadId field: the thread comes from the
    // session id, so the sidebar globe shows after a reload re-attaches.
    dispatchBrowserSessionEvent('browser-session:ready', { sessionId: SESSION, url: 'x' });
    expect(useBrowserLiveThreadsStore.getState().byThread).toEqual({ t1: true });
  });

  test('ignores another session', () => {
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:ready', { sessionId: 'thread:other', url: 'x' });
    expect(useBrowserPanelStore.getState().sessionStatus).toBe('spawning');
  });
});

describe('browser-session:navigated', () => {
  test('the URL bar follows the page', () => {
    attachingTo(SESSION, { url: 'https://a.test/', loadedUrl: 'https://a.test/' });
    dispatchBrowserSessionEvent('browser-session:navigated', {
      sessionId: SESSION,
      url: 'https://b.test/',
    });
    const s = useBrowserPanelStore.getState();
    expect(s.url).toBe('https://b.test/');
    expect(s.loadedUrl).toBe('https://b.test/');
  });

  test('keeps what the user is typing', () => {
    attachingTo(SESSION, { url: 'https://typ', loadedUrl: 'https://a.test/' });
    dispatchBrowserSessionEvent('browser-session:navigated', {
      sessionId: SESSION,
      url: 'https://b.test/',
    });
    const s = useBrowserPanelStore.getState();
    expect(s.url).toBe('https://typ');
    expect(s.loadedUrl).toBe('https://b.test/');
  });
});

describe('recoverBrowserPanelSession', () => {
  test("re-attaches the panel's thread session", () => {
    const attachThreadSession = vi.fn(async () => {});
    useBrowserPanelStore.setState({ sessionThreadId: 't1', attachThreadSession });
    recoverBrowserPanelSession();
    expect(attachThreadSession).toHaveBeenCalledWith('t1');
  });

  test('does nothing without a thread session', () => {
    const attachThreadSession = vi.fn(async () => {});
    useBrowserPanelStore.setState({ sessionThreadId: null, attachThreadSession });
    recoverBrowserPanelSession();
    expect(attachThreadSession).not.toHaveBeenCalled();
  });
});

describe('browser-session:closed', () => {
  test("the answer to the panel's own close does not end a session reopened since", async () => {
    attachingTo(SESSION);
    useBrowserPanelStore.setState({ sessionStatus: 'ready', sessionThreadId: 't1' });
    await useBrowserPanelStore.getState().endBrowserSession(); // sends close(SESSION, 'user')
    expect(clientCalls.close).toHaveBeenCalledWith(SESSION, 'user', expect.any(String));

    // The thread's session is reopened (same id) before the runner's answer arrives.
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:closed', { sessionId: SESSION, reason: 'user' });

    expect(useBrowserPanelStore.getState().sessionStatus).toBe('spawning');
  });

  test('an own close that was never answered does not swallow a later real one', async () => {
    attachingTo(SESSION);
    useBrowserPanelStore.setState({ sessionStatus: 'ready', sessionThreadId: 't1' });
    vi.useFakeTimers(); // bun fakes Date along with the timers
    try {
      await useBrowserPanelStore.getState().endBrowserSession(); // the runner never answers
      setSystemTime(Date.now() + 60_000);

      attachingTo(SESSION);
      useBrowserPanelStore.setState({ sessionStatus: 'ready' });
      dispatchBrowserSessionEvent('browser-session:closed', { sessionId: SESSION, reason: 'user' });
    } finally {
      vi.useRealTimers();
    }
    expect(useBrowserPanelStore.getState().sessionStatus).toBe('disconnected');
  });

  test('two closes are answered by two events, neither ending the newest session', async () => {
    for (let i = 0; i < 2; i++) {
      attachingTo(SESSION);
      useBrowserPanelStore.setState({ sessionStatus: 'ready', sessionThreadId: 't1' });
      await useBrowserPanelStore.getState().endBrowserSession();
    }
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:closed', { sessionId: SESSION, reason: 'user' });
    dispatchBrowserSessionEvent('browser-session:closed', { sessionId: SESSION, reason: 'user' });

    expect(useBrowserPanelStore.getState().sessionStatus).toBe('spawning');
  });

  test('with the echoed id, only the answer to this tab’s own close is ignored', async () => {
    clientCalls.close.mockClear();
    attachingTo(SESSION);
    useBrowserPanelStore.setState({ sessionStatus: 'ready', sessionThreadId: 't1' });
    await useBrowserPanelStore.getState().endBrowserSession();
    const ownCloseId: string = clientCalls.close.mock.calls[0]?.[2];
    expect(ownCloseId).toBeTruthy();

    attachingTo(SESSION);
    useBrowserPanelStore.setState({ sessionStatus: 'ready' });
    // Another tab closes the reopened session while this tab's close is unanswered.
    dispatchBrowserSessionEvent('browser-session:closed', {
      sessionId: SESSION,
      reason: 'user',
      closeId: 'another-tab',
    });
    expect(useBrowserPanelStore.getState().sessionStatus).toBe('disconnected');

    // This tab's answer, however late, is still recognised as its own.
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:closed', {
      sessionId: SESSION,
      reason: 'user',
      closeId: ownCloseId,
    });
    expect(useBrowserPanelStore.getState().sessionStatus).toBe('spawning');
  });

  test('a close the panel did not send still ends the session', () => {
    attachingTo(SESSION);
    useBrowserPanelStore.setState({ sessionStatus: 'ready' });
    dispatchBrowserSessionEvent('browser-session:closed', { sessionId: SESSION, reason: 'user' });

    expect(useBrowserPanelStore.getState().sessionStatus).toBe('disconnected');
  });

  test('a close caused by an error shows what the runner said', () => {
    attachingTo(SESSION);
    dispatchBrowserSessionEvent('browser-session:closed', {
      sessionId: SESSION,
      reason: 'error',
      message: 'browser-unavailable: Chromium is not installed on the runner.',
    });

    const state = useBrowserPanelStore.getState();
    expect(state.sessionStatus).toBe('disconnected');
    expect(state.sessionError).toBe(
      'browser-unavailable: Chromium is not installed on the runner.',
    );
  });
});

describe('browser-session:agent-opened', () => {
  test('attaches when the agent opens a browser on the thread the panel follows (grid: no URL thread)', () => {
    useBrowserPanelStore.setState({ panelThreadId: 't1' });
    dispatchBrowserSessionEvent('browser-session:agent-opened', {
      sessionId: SESSION,
      threadId: 't1',
      url: 'https://example.com/',
    });
    const s = useBrowserPanelStore.getState();
    expect(s.open).toBe(true);
    expect(s.sessionId).toBe(SESSION);
    expect(s.sessionThreadId).toBe('t1');
  });

  test('leaves the panel alone for a thread it does not follow', () => {
    useBrowserPanelStore.setState({ panelThreadId: 't2' });
    dispatchBrowserSessionEvent('browser-session:agent-opened', {
      sessionId: SESSION,
      threadId: 't1',
      url: 'https://example.com/',
    });
    expect(useBrowserPanelStore.getState().sessionId).toBeNull();
  });
});
