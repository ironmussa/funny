/**
 * Session lifecycle rules of the browser session manager: ownership checks,
 * panel-owned vs thread-bound reaping, detach, and thread deletion.
 */

import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => ({ emitToUser: vi.fn() }))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: mocks.emitToUser } }));

import { errAsync, okAsync } from 'neverthrow';

import { resetBrowserEngine, selectBrowserEngine } from '../../services/browser-engine/engine.js';
import {
  browserSessionManager,
  panelViewportSize,
  type BrowserSession,
} from '../../services/browser-session-manager.js';
import { USER_CONTROL_GRACE_MS } from '../../services/browser-session/control.js';
import {
  buildBrowserSession,
  buildBrowserTab,
  fakeBrowserHost,
  stubChromeSession,
} from '../helpers/builders-agents.js';

const manager = browserSessionManager;
const sessions = manager['sessions'];
const MIN = 60_000;

function addSession(overrides: Partial<BrowserSession>) {
  const s = buildBrowserSession(overrides);
  sessions.set(s.sessionId, s);
  return s;
}

describe('BrowserSessionManager lifecycle', () => {
  let close: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sessions.clear();
    mocks.emitToUser.mockClear();
    close?.mockRestore();
    close = vi.spyOn(manager, 'close').mockImplementation(async (id: string) => {
      sessions.delete(id);
    });
  });

  test('refuses sessions owned by another user', () => {
    addSession({ sessionId: 'panel-1', userId: 'u1' });
    expect(browserSessionManager.getOwned('u2', 'panel-1')).toBeNull();
    expect(browserSessionManager.getOwned('u1', 'panel-1')).not.toBeNull();
  });

  test('foreign input is dropped', async () => {
    const s = addSession({ sessionId: 'panel-1', userId: 'u1' });
    const dispatchMouseEvent = vi.fn();
    s.chromeSession = stubChromeSession({ dispatchMouseEvent });
    await browserSessionManager.dispatchInput('u2', 'panel-1', {
      sessionId: 'panel-1',
      kind: 'mouseDown',
      x: 1,
      y: 1,
    });
    expect(dispatchMouseEvent).not.toHaveBeenCalled();
  });

  test('the panel stream settings restart the screencast only when the plan changes', async () => {
    const s = addSession({ sessionId: 'panel-1', userId: 'u1' });
    const setScreencast = vi.fn(() => okAsync(undefined));
    s.chromeSession = stubChromeSession({ setScreencast, setViewport: vi.fn(async () => {}) });
    const stream = (displayWidth: number) =>
      browserSessionManager.dispatchInput('u1', 'panel-1', {
        sessionId: 'panel-1',
        kind: 'stream',
        streamQuality: 'auto',
        displayWidth,
        displayHeight: 600,
      });

    await stream(900);
    expect(setScreencast).toHaveBeenLastCalledWith({
      maxWidth: 960,
      maxHeight: 540,
      quality: 60,
      everyNthFrame: 1,
    });
    // A resize within the same width step changes nothing.
    await stream(910);
    expect(setScreencast).toHaveBeenCalledTimes(1);

    // A phone viewport is smaller than the panel: its own size caps the frames.
    await browserSessionManager.setViewport(s, 390, 844);
    expect(setScreencast).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxWidth: 320, maxHeight: 693 }),
    );
  });

  test('a failed restart keeps the previous plan so the next change retries', async () => {
    const s = addSession({ sessionId: 'panel-1', userId: 'u1' });
    const setScreencast = vi
      .fn()
      .mockReturnValueOnce(errAsync(new Error('cdp closed')))
      .mockReturnValue(okAsync(undefined));
    s.chromeSession = stubChromeSession({ setScreencast });
    const input = {
      sessionId: 'panel-1',
      kind: 'stream' as const,
      streamQuality: 'high' as const,
    };
    await browserSessionManager.dispatchInput('u1', 'panel-1', input);
    expect(s.screencastPlan).toBeNull();
    await browserSessionManager.dispatchInput('u1', 'panel-1', input);
    expect(setScreencast).toHaveBeenCalledTimes(2);
    expect(s.screencastPlan).toMatchObject({ maxWidth: 1920, quality: 80 });
  });

  test('panel-owned session closes when the heartbeat is lost', () => {
    addSession({ sessionId: 'panel-1', lastHeartbeat: 0 });
    browserSessionManager.reap(2 * MIN);
    expect(close).toHaveBeenCalledWith('panel-1', 'heartbeat');
  });

  test('thread-bound session only detaches when the heartbeat is lost', () => {
    const s = addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      lastHeartbeat: 0,
      lastAgentActivity: 0,
    });
    browserSessionManager.reap(2 * MIN);
    expect(close).not.toHaveBeenCalled();
    expect(s.panelAttached).toBe(false);
  });

  test('with no panel, a thread session closes 5 minutes after its last use', () => {
    addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      panelAttached: false,
      lastHeartbeat: 0,
      lastAgentActivity: 0,
    });
    browserSessionManager.reap(4 * MIN);
    expect(close).not.toHaveBeenCalled();
    browserSessionManager.reap(6 * MIN);
    expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
  });

  test('with no panel, the moment the panel went away counts as the last use', () => {
    addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      panelAttached: false,
      lastHeartbeat: 20 * MIN,
      lastAgentActivity: 0,
    });
    browserSessionManager.reap(24 * MIN);
    expect(close).not.toHaveBeenCalled();
    browserSessionManager.reap(26 * MIN);
    expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
  });

  describe('while a panel shows the session', () => {
    const watched = (over: Partial<BrowserSession> = {}) =>
      addSession({
        sessionId: 'thread:t1',
        threadId: 't1',
        owner: 'thread',
        panelAttached: true,
        // The panel's heartbeat is fresh at every reap below.
        lastHeartbeat: 60 * MIN,
        lastAgentActivity: 0,
        ...over,
      });

    test('an open panel alone does not keep it: it closes after 30 unused minutes', () => {
      watched();
      browserSessionManager.reap(29 * MIN);
      expect(close).not.toHaveBeenCalled();
      browserSessionManager.reap(31 * MIN);
      expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
    });

    test('the user acting on the page keeps it open', () => {
      watched({ lastUserActivity: 20 * MIN });
      browserSessionManager.reap(31 * MIN);
      expect(close).not.toHaveBeenCalled();
    });

    test('the agent using it keeps it open', () => {
      watched({ lastAgentActivity: 20 * MIN });
      browserSessionManager.reap(31 * MIN);
      expect(close).not.toHaveBeenCalled();
    });
  });

  test('a running agent keeps its browser, and the idle time starts when it stops', () => {
    addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      panelAttached: false,
      lastHeartbeat: 0,
      lastAgentActivity: 0,
    });
    let running = true;
    const restore = manager['agentRunning'];
    manager['agentRunning'] = (threadId) => running && threadId === 't1';
    try {
      browserSessionManager.reap(60 * MIN);
      expect(close).not.toHaveBeenCalled();
      running = false;
      browserSessionManager.reap(64 * MIN);
      expect(close).not.toHaveBeenCalled();
      browserSessionManager.reap(66 * MIN);
      expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
    } finally {
      manager['agentRunning'] = restore;
    }
  });

  test('input from the panel counts as the user acting on the page', async () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    s.chromeSession = stubChromeSession({ dispatchMouseEvent: vi.fn() });
    await browserSessionManager.dispatchInput('u1', 'thread:t1', {
      sessionId: 'thread:t1',
      kind: 'mouseDown',
      x: 1,
      y: 1,
    });
    expect(s.lastUserActivity).toBeGreaterThan(0);
    // The panel's heartbeat is not use.
    const before = s.lastUserActivity;
    browserSessionManager.heartbeat('u1', 'thread:t1');
    expect(s.lastUserActivity).toBe(before);
  });

  test('a click or a key from the panel takes control; a mouse move does not', async () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    s.chromeSession = stubChromeSession({
      dispatchMouseEvent: vi.fn(),
      dispatchKeyEvent: vi.fn(),
    });
    const input = (kind: 'mouseMove' | 'mouseDown' | 'keyDown') =>
      browserSessionManager.dispatchInput('u1', 'thread:t1', {
        sessionId: 'thread:t1',
        kind,
        x: 1,
        y: 1,
        key: 'a',
      });
    await input('mouseMove');
    expect(s.controller).toBe('agent');
    await input('mouseDown');
    expect(s.controller).toBe('user');
    expect(mocks.emitToUser).toHaveBeenCalled();
    browserSessionManager.control(s, 'hand-back');
    await input('keyDown');
    expect(s.controller).toBe('user');
  });

  test('an agent action takes control back once the user stops driving', () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    const clicked = 1_000_000;
    browserSessionManager.control(s, 'user-drove', clicked);
    // The user is in the middle of something: the agent waits.
    expect(browserSessionManager.control(s, 'agent-acts', clicked + 1_000)).toBe(false);
    expect(s.controller).toBe('user');
    const later = clicked + USER_CONTROL_GRACE_MS;
    expect(browserSessionManager.control(s, 'agent-acts', later)).toBe(true);
    expect(s.controller).toBe('agent');
  });

  test('handing back lets the agent act at once', async () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    browserSessionManager.control(s, 'user-drove');
    await browserSessionManager.dispatchInput('u1', 'thread:t1', {
      sessionId: 'thread:t1',
      kind: 'releaseControl',
    });
    expect(s.controller).toBe('agent');
    expect(s.lastUserAction).toBe(0);
  });

  test('recent agent activity keeps a thread session open', () => {
    addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      panelAttached: false,
      lastHeartbeat: 0,
      lastAgentActivity: 12 * MIN,
    });
    browserSessionManager.reap(16 * MIN);
    expect(close).not.toHaveBeenCalled();
  });

  test('detach keeps a thread session; close from a panel-owned session closes it', async () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    await browserSessionManager.closeFromClient('u1', 'thread:t1', 'detach');
    expect(close).not.toHaveBeenCalled();
    expect(s.panelAttached).toBe(false);

    addSession({ sessionId: 'panel-1' });
    await browserSessionManager.closeFromClient('u1', 'panel-1', 'detach');
    expect(close).toHaveBeenCalledWith('panel-1', 'user', undefined);
  });

  test('a client close passes its id on, for the closed event to echo', async () => {
    addSession({ sessionId: 'panel-2' });
    await browserSessionManager.closeFromClient('u1', 'panel-2', 'user', 'c-1');
    expect(close).toHaveBeenCalledWith('panel-2', 'user', 'c-1');
  });

  test('attach attempt for a missing session reports not_found and creates nothing', async () => {
    const result = await browserSessionManager.open('u1', 'thread:t9', '', { origin: 'panel' });
    expect(result).toBeNull();
    expect(mocks.emitToUser).toHaveBeenCalledWith('u1', {
      type: 'browser-session:closed',
      threadId: '',
      data: { sessionId: 'thread:t9', reason: 'not_found', threadId: 't9' },
    });
  });

  test('concurrent opens for the same id create one tab and one session', async () => {
    // Opening a tab awaits Chromium; make it slow so both opens race past the
    // `sessions` map miss before either registers. Without serialisation the
    // second open would create a second tab and orphan the first (issue #212).
    // openTab / startSession / emitReady are private, so they are replaced as own
    // properties (shadowing the prototype) and restored by deleting them.
    const openTab = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return {
        host: fakeBrowserHost({ port: 9300, closeTab: vi.fn(async () => {}) }),
        tab: buildBrowserTab(),
      };
    });
    manager['openTab'] = openTab;
    manager['startSession'] = vi.fn(async () => undefined);
    const navigate = vi.spyOn(manager, 'navigate').mockResolvedValue(undefined);
    manager['emitReady'] = vi.fn();

    const [a, b] = await Promise.all([
      browserSessionManager.open('u1', 'panel-9', 'https://example.com', { origin: 'panel' }),
      browserSessionManager.open('u1', 'panel-9', 'https://example.com', { origin: 'panel' }),
    ]);

    expect(openTab).toHaveBeenCalledTimes(1);
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(sessions.size).toBe(1);

    Reflect.deleteProperty(manager, 'openTab');
    Reflect.deleteProperty(manager, 'startSession');
    navigate.mockRestore();
    Reflect.deleteProperty(manager, 'emitReady');
  });

  test('deleting a thread closes its session', async () => {
    addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    await browserSessionManager.closeForThread('u1', 't1');
    expect(close).toHaveBeenCalledWith('thread:t1', 'thread_deleted');
  });

  test('runExclusive serialises work on a session', async () => {
    const s = addSession({});
    const order: string[] = [];
    const slow = browserSessionManager.runExclusive(s, async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('slow');
    });
    const fast = browserSessionManager.runExclusive(s, async () => {
      order.push('fast');
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(['slow', 'fast']);
  });
});

describe('panelViewportSize', () => {
  test('accepts a phone size and a desktop size', () => {
    expect(panelViewportSize({ width: 390, height: 844 })).toEqual({ width: 390, height: 844 });
    expect(panelViewportSize({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  test('refuses a missing, fractional or out-of-range size', () => {
    expect(panelViewportSize({})).toBeNull();
    expect(panelViewportSize({ width: 390.5, height: 844 })).toBeNull();
    expect(panelViewportSize({ width: 100, height: 844 })).toBeNull();
    expect(panelViewportSize({ width: 390, height: 5000 })).toBeNull();
  });
});

describe('BrowserSessionManager on the agent-browser engine (openspec agent-browser-engine, D9)', () => {
  test('refuses to open a session rather than falling back to Playwright', async () => {
    sessions.clear();
    selectBrowserEngine({ FUNNY_BROWSER_ENGINE: 'agent-browser' });
    try {
      await expect(
        manager.open('u1', 'thread:t1', 'https://example.com', { origin: 'agent' }),
      ).rejects.toThrow(/^browser-unavailable: .*FUNNY_BROWSER_ENGINE=agent-browser/);
      expect(manager.findByThread('u1', 't1')).toBeNull();
    } finally {
      resetBrowserEngine();
    }
  });
});
