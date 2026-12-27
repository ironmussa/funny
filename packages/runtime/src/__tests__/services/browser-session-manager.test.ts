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

import {
  browserSessionManager,
  panelViewportSize,
  type BrowserSession,
} from '../../services/browser-session-manager.js';
import { takeControlNotice } from '../../services/browser-session/control.js';
import {
  buildAgentBrowserSession,
  buildBrowserSession,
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
      maxFps: 12,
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

    test('the user acting after the agent keeps it open for 30 minutes', () => {
      watched({ lastAgentActivity: 20 * MIN, lastUserActivity: 21 * MIN });
      browserSessionManager.reap(50 * MIN);
      expect(close).not.toHaveBeenCalled();
      browserSessionManager.reap(52 * MIN);
      expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
    });
  });

  describe('once the agent finished with the browser', () => {
    const usedByAgent = (over: Partial<BrowserSession> = {}) =>
      addSession({
        sessionId: 'thread:t1',
        threadId: 't1',
        owner: 'thread',
        panelAttached: true,
        lastHeartbeat: 60 * MIN,
        lastAgentActivity: 10 * MIN,
        lastUserActivity: 0,
        ...over,
      });

    const withAgent = (run: (setRunning: (r: boolean) => void) => void) => {
      let running = true;
      const restore = manager['agentRunning'];
      manager['agentRunning'] = (threadId) => running && threadId === 't1';
      try {
        run((r) => {
          running = r;
        });
      } finally {
        manager['agentRunning'] = restore;
      }
    };

    test('it closes a minute after the agent stops, even with a panel open', () => {
      usedByAgent();
      withAgent((setRunning) => {
        browserSessionManager.reap(20 * MIN);
        expect(close).not.toHaveBeenCalled();
        setRunning(false);
        browserSessionManager.reap(20 * MIN + 30_000);
        expect(close).not.toHaveBeenCalled();
        browserSessionManager.reap(21 * MIN + 30_000);
        expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
      });
    });

    test('a running agent that never used it does not close the browser the user opened', () => {
      usedByAgent({ lastAgentActivity: 0, lastUserActivity: 5 * MIN });
      withAgent((setRunning) => {
        browserSessionManager.reap(20 * MIN);
        setRunning(false);
        browserSessionManager.reap(25 * MIN);
        expect(close).not.toHaveBeenCalled();
        browserSessionManager.reap(51 * MIN);
        expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
      });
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

  test('the user keeps control until they hand it back, however long they are idle', () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    const clicked = 1_000_000;
    browserSessionManager.control(s, 'user-drove', clicked);
    expect(browserSessionManager.control(s, 'agent-acts', clicked + 1_000)).toBe(false);
    expect(browserSessionManager.control(s, 'agent-acts', clicked + 60 * MIN)).toBe(false);
    expect(s.controller).toBe('user');
    browserSessionManager.control(s, 'hand-back', clicked + 61 * MIN);
    expect(browserSessionManager.control(s, 'agent-acts', clicked + 61 * MIN)).toBe(true);
    expect(s.controller).toBe('agent');
  });

  test('a tab the user only opened is not held: the agent may act on it', () => {
    const s = addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      controller: 'user',
    });
    expect(browserSessionManager.control(s, 'agent-acts')).toBe(true);
    expect(s.controller).toBe('agent');
  });

  test('handing back records the span the user held the page', () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    browserSessionManager.control(s, 'user-drove', 1_000);
    browserSessionManager.control(s, 'user-drove', 5_000);
    browserSessionManager.control(s, 'hand-back', 9_000);
    expect(s.returnedControl).toEqual({ from: 1_000, to: 9_000 });
    expect(s.userHeldSince).toBe(0);
  });

  test('the agent is told once, after a hand-back, how long the user had the page', () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    expect(takeControlNotice(s, 'https://a.test/')).toBeNull();
    browserSessionManager.control(s, 'user-drove', Date.UTC(2026, 0, 1, 10, 0, 0));
    // Not while the user still holds the page.
    expect(takeControlNotice(s, 'https://a.test/')).toBeNull();
    browserSessionManager.control(s, 'hand-back', Date.UTC(2026, 0, 1, 10, 2, 5));
    expect(takeControlNotice(s, 'https://b.test/form')).toBe(
      'The user had the browser from 2026-01-01T10:00:00.000Z to 2026-01-01T10:02:05.000Z (2 min 5 s) and handed it back to you. The page is now https://b.test/form. It may have changed while they had it: take a new browser_snapshot before you act on it.',
    );
    expect(takeControlNotice(s, 'https://b.test/form')).toBeNull();
  });

  test("the agent's take-over request reaches the panel and handing back (or dismissing) answers it", () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    browserSessionManager.requestTakeover(s, 'Log in to GitHub');
    expect(mocks.emitToUser).toHaveBeenLastCalledWith(
      'u1',
      expect.objectContaining({
        type: 'browser-session:controller',
        data: expect.objectContaining({ controller: 'agent', takeoverRequest: 'Log in to GitHub' }),
      }),
    );
    // Dismissed without taking the page: no controller change, but the panel is told.
    browserSessionManager.control(s, 'hand-back');
    expect(s.takeoverRequest).toBeNull();
    const last = mocks.emitToUser.mock.calls.at(-1)?.[1] as { data: Record<string, unknown> };
    expect(last.data).toMatchObject({ sessionId: 'thread:t1', controller: 'agent' });
    expect(last.data).not.toHaveProperty('takeoverRequest');
  });

  test('handing back lets the agent act at once', async () => {
    const s = addSession({ sessionId: 'thread:t1', threadId: 't1', owner: 'thread' });
    browserSessionManager.control(s, 'user-drove');
    await browserSessionManager.dispatchInput('u1', 'thread:t1', {
      sessionId: 'thread:t1',
      kind: 'releaseControl',
    });
    expect(s.controller).toBe('agent');
    expect(s.userHeldSince).toBe(0);
  });

  test('recent agent activity keeps a thread session open for a minute', () => {
    addSession({
      sessionId: 'thread:t1',
      threadId: 't1',
      owner: 'thread',
      panelAttached: false,
      lastHeartbeat: 0,
      lastAgentActivity: 12 * MIN,
    });
    browserSessionManager.reap(12 * MIN + 30_000);
    expect(close).not.toHaveBeenCalled();
    browserSessionManager.reap(13 * MIN + 30_000);
    expect(close).toHaveBeenCalledWith('thread:t1', 'idle');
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
    // Opening a tab awaits the browser; make it slow so both opens race past the
    // `sessions` map miss before either registers. Without serialisation the
    // second open would create a second tab and orphan the first (issue #212).
    // openTab / startSession / emitReady are private, so they are replaced as own
    // properties (shadowing the prototype) and restored by deleting them.
    const openTab = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { session: buildAgentBrowserSession({ sessionId: 'panel-9' }) };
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
