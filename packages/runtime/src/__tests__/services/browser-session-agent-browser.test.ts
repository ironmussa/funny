/**
 * `BrowserSessionManager` on a runner set to `FUNNY_BROWSER_ENGINE=agent-browser`
 * (openspec `agent-browser-engine`, 4.2): the session's tab comes from the
 * engine, the panel's `ChromeSession` attaches to it through the engine's
 * DevTools URL, navigation and dialogs come from that client, panel input
 * reaches it, and closing goes back to the engine.
 */

import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { EventEmitter } from 'events';

const mocks = (() => ({
  emitToUser: vi.fn(),
  instances: [] as Array<
    EventEmitter & Record<string, ReturnType<typeof vi.fn>> & { options: unknown }
  >,
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/ws-broker.js', () => ({
  wsBroker: { emitToUser: mocks.emitToUser },
}));
mock.module('@funny/core/chrome', () => ({
  ChromeSession: class extends EventEmitter {
    options: unknown;
    connect = vi.fn(async () => {});
    setViewport = vi.fn(async () => {});
    navigate = vi.fn(async () => {});
    execute = vi.fn(async () => undefined);
    screenshot = vi.fn(async () => 'jpeg');
    setScreencast = vi.fn(() => ({ map: () => undefined }));
    handleDialog = vi.fn(async () => {});
    dispatchMouseEvent = vi.fn(async () => {});
    disconnect = vi.fn(async () => {});
    constructor(options: unknown) {
      super();
      this.options = options;
      // SAFETY: the instance is this mock class; tests read its vi.fn members.
      mocks.instances.push(this as never);
    }
  },
}));

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { BrowserToolError } from '../../services/browser-automation/browser-tools.js';
import { resetBrowserEngine, selectBrowserEngine } from '../../services/browser-engine/engine.js';
import { browserSessionManager } from '../../services/browser-session-manager.js';

const manager = browserSessionManager;
const CDP = 'ws://127.0.0.1:9333/devtools/browser/abc';

function engineSession(
  sessionId: string,
  threadId: string | null,
  mode: 'embedded' | 'headless' = 'headless',
) {
  return {
    sessionId,
    userId: 'u1',
    threadId,
    url: 'about:blank',
    persistent: true,
    daemon: 'sX',
    flags: [],
    readOnly: false,
    targetId: 'T1',
    backgroundTargets: [],
    cdpUrl: CDP,
    mode,
    desktopInstanceId: mode === 'embedded' ? 'app-1' : null,
    panelAttached: false,
    lastHeartbeat: 0,
    lastAgentActivity: 0,
    lastUserActivity: 0,
  };
}

const engine = {
  open: vi.fn(
    (
      _u: string,
      id: string,
      o: { threadId: string | null },
    ): ResultAsync<ReturnType<typeof engineSession>, BrowserToolError> =>
      okAsync(engineSession(id, o.threadId)),
  ),
  close: vi.fn(async () => {}),
  clearProfile: vi.fn(async () => {}),
  touch: vi.fn(),
  closeAll: vi.fn(async () => {}),
};

function events(type: string) {
  return mocks.emitToUser.mock.calls
    .map(([, event]) => event as { type: string; data: Record<string, unknown> })
    .filter((e) => e.type === type)
    .map((e) => e.data);
}

beforeEach(() => {
  selectBrowserEngine({ FUNNY_BROWSER_ENGINE: 'agent-browser' });
  manager['sessions'].clear();
  manager['agentEngine'] = engine as never;
  mocks.instances.length = 0;
  mocks.emitToUser.mockClear();
  for (const fn of Object.values(engine)) fn.mockClear();
});

afterEach(async () => {
  await manager.closeAll();
  resetBrowserEngine();
});

describe('agent-browser sessions in the session manager', () => {
  test("open takes the engine's tab and attaches the panel client to it", async () => {
    const s = await manager.openForThread('u1', 't1', 'https://example.com');
    expect(engine.open).toHaveBeenCalledWith('u1', 'thread:t1', {
      threadId: 't1',
      url: '',
      ephemeral: false,
      readOnly: false,
      origin: 'agent',
    });
    expect(s!.backend.kind).toBe('agent-browser');
    const cs = mocks.instances[0]!;
    expect(cs.options).toMatchObject({
      targetId: 'T1',
      targetUrl: 'ws://127.0.0.1:9333/devtools/page/T1',
    });
    expect(cs.navigate).toHaveBeenCalledWith('https://example.com');
    expect(events('browser-session:ready')[0]).toMatchObject({
      sessionId: 'thread:t1',
      host: 'headless',
      targetId: 'T1',
    });
  });

  test("a read-only thread's session opens read-only on the engine (5.7)", async () => {
    await manager.openForThread('u1', 't9', 'https://example.com', 'persistent', true);
    expect(engine.open.mock.calls[0]![2]).toMatchObject({ readOnly: true });
  });

  test('an embedded session is announced to the panel as embedded, with its desktop app (7.3)', async () => {
    engine.open.mockImplementationOnce((_u, id, o) =>
      okAsync(engineSession(id, o.threadId, 'embedded')),
    );
    await manager.openForThread('u1', 't5', 'https://example.com');
    expect(events('browser-session:ready')[0]).toMatchObject({
      host: 'embedded',
      desktopInstanceId: 'app-1',
    });
  });

  test('an ephemeral profile opens an ephemeral engine session', async () => {
    await manager.openForThread('u1', 't2', 'https://example.com', 'ephemeral');
    expect(engine.open.mock.calls[0]![2]).toMatchObject({ ephemeral: true });
  });

  test('a failed engine open is a browser-unavailable error and a closed event', async () => {
    engine.open.mockImplementationOnce(() =>
      errAsync({ code: 'browser-unavailable', message: 'agent-browser is not installed' }),
    );
    await expect(manager.openForThread('u1', 't3', 'https://example.com')).rejects.toThrow(
      /^browser-unavailable: agent-browser is not installed/,
    );
    expect(events('browser-session:closed')[0]).toMatchObject({
      sessionId: 'thread:t3',
      reason: 'error',
    });
    expect(manager.findByThread('u1', 't3')).toBeNull();
  });

  test('main-frame navigation updates the URL and expires the refs', async () => {
    const s = (await manager.openForThread('u1', 't1', 'https://example.com'))!;
    s.refs.recordSnapshot('- button "Go" [ref=e1]');
    expect(s.refs.check('e1').ok).toBe(true);
    mocks.instances[0]!.emit('mainFrameNavigated', 'https://example.com/next');
    expect(s.url).toBe('https://example.com/next');
    expect(s.refs.check('e1')).toEqual({ ok: false, reason: 'navigation' });
    expect(events('browser-session:navigated').at(-1)).toMatchObject({
      url: 'https://example.com/next',
    });
  });

  test('a dialog is held, shown, and answered through the panel client', async () => {
    const s = (await manager.openForThread('u1', 't1', 'https://example.com'))!;
    const cs = mocks.instances[0]!;
    cs.emit('dialog', { type: 'prompt', message: 'name?', defaultPrompt: 'x' });
    expect(s.pendingDialog).toMatchObject({ type: 'prompt', message: 'name?', defaultValue: 'x' });
    expect(events('browser-session:dialog').at(-1)).toMatchObject({
      dialog: { type: 'prompt', message: 'name?', defaultValue: 'x' },
    });

    await manager.dispatchInput('u1', 'thread:t1', {
      sessionId: 'thread:t1',
      kind: 'dialog',
      accept: true,
      promptText: 'Ana',
    });
    expect(cs.handleDialog).toHaveBeenCalledWith(true, 'Ana');
    expect(s.pendingDialog).toBeNull();
  });

  test('a dialog answered elsewhere clears the pending one', async () => {
    const s = (await manager.openForThread('u1', 't1', 'https://example.com'))!;
    const cs = mocks.instances[0]!;
    cs.emit('dialog', { type: 'alert', message: 'hi', defaultPrompt: '' });
    cs.emit('dialogClosed');
    expect(s.pendingDialog).toBeNull();
    expect(events('browser-session:dialog').at(-1)).toMatchObject({ dialog: null });
  });

  test('panel input reaches the panel client', async () => {
    await manager.open('u1', 'panel-1', 'https://example.com', { origin: 'panel' });
    await manager.dispatchInput('u1', 'panel-1', {
      sessionId: 'panel-1',
      kind: 'mouseDown',
      x: 10,
      y: 20,
      button: 'left',
      clickCount: 1,
    });
    expect(mocks.instances[0]!.dispatchMouseEvent).toHaveBeenCalled();
  });

  test('closing disconnects the panel client and closes the engine session', async () => {
    await manager.openForThread('u1', 't1', 'https://example.com');
    await manager.closeForThread('u1', 't1');
    expect(mocks.instances[0]!.disconnect).toHaveBeenCalled();
    expect(engine.close).toHaveBeenCalledWith('u1', 'thread:t1', 'thread-closed');
    expect(events('browser-session:closed').at(-1)).toMatchObject({ reason: 'thread_deleted' });
  });

  test('clearing the profile clears the engine profile too', async () => {
    await manager.clearProfile('u1');
    expect(engine.clearProfile).toHaveBeenCalledWith('u1');
  });

  test("the panel's heartbeat keeps the engine's daemon alive", async () => {
    await manager.openForThread('u1', 't1', 'https://example.com');
    manager.heartbeat('u1', 'thread:t1');
    expect(engine.touch).toHaveBeenCalledWith('u1', 'thread:t1');
  });

  test('a dropped panel client attaches again once, then the session closes', async () => {
    const s = (await manager.openForThread('u1', 't1', 'https://example.com'))!;
    mocks.instances[0]!.emit('disconnect');
    await Bun.sleep(300);
    expect(mocks.instances).toHaveLength(2);
    expect(s.chromeSession).toBe(mocks.instances[1] as never);
    expect(manager.findByThread('u1', 't1')).not.toBeNull();

    mocks.instances[1]!.emit('disconnect');
    await Bun.sleep(300);
    expect(manager.findByThread('u1', 't1')).toBeNull();
    expect(events('browser-session:closed').at(-1)).toMatchObject({ reason: 'error' });
    expect(engine.close).toHaveBeenCalledWith('u1', 'thread:t1', 'error');
  });
});
