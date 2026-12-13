import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { WebSocket } from 'ws';

import { CdpRelayServer } from '../relay/cdp-relay.js';
import { readRelayDescriptor, resolveRelayDescriptorPath } from '../relay/descriptor.js';
import type {
  CdpPayload,
  DebuggerEventLike,
  DebuggerLike,
  ElectronCookieLike,
  RelayAdapter,
  RelayTab,
  TabSessionLike,
} from '../relay/types.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-relay-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeSession(): TabSessionLike {
  const store: ElectronCookieLike[] = [];
  return {
    cookies: {
      async get() {
        return [...store];
      },
      async set(details) {
        const idx = store.findIndex((c) => c.name === details.name);
        const entry: ElectronCookieLike = {
          name: details.name,
          value: details.value,
          domain: details.domain ?? new URL(details.url).hostname,
          path: details.path ?? '/',
          secure: details.secure,
          httpOnly: details.httpOnly,
          expirationDate: details.expirationDate,
        };
        if (idx >= 0) store[idx] = entry;
        else store.push(entry);
      },
      async remove(_url, name) {
        const idx = store.findIndex((c) => c.name === name);
        if (idx >= 0) store.splice(idx, 1);
      },
    },
  };
}

function createFakeTab(targetId: string, browserContextId: string | null, session: TabSessionLike) {
  let attached = false;
  let destroyed = false;
  let url = 'about:blank';
  const listeners: Array<
    (event: DebuggerEventLike, method: string, params: CdpPayload, sessionId: string) => void
  > = [];

  const dbg: DebuggerLike = {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    async sendCommand(method, params) {
      if (method === 'Page.navigate' && typeof params?.url === 'string') {
        url = params.url;
        return { frameId: 'main' };
      }
      if (method === 'Runtime.evaluate') {
        return { result: { value: `eval:${String(params?.expression)}` } };
      }
      return { echoed: method };
    },
    on(_event, listener) {
      listeners.push(listener);
    },
  };

  const tab: RelayTab & {
    emitDebuggerEvent(method: string, params: CdpPayload, childSessionId?: string): void;
  } = {
    targetId,
    browserContextId,
    cdp: dbg,
    session,
    getTitle: () => `Title ${targetId}`,
    getUrl: () => url,
    isDestroyed: () => destroyed,
    close: () => {
      destroyed = true;
    },
    emitDebuggerEvent(method, params, childSessionId = '') {
      for (const listener of listeners) listener({}, method, params, childSessionId);
    },
  };

  return tab;
}

function createFakeAdapter() {
  const defaultSession = createFakeSession();
  const contextSessions = new Map<string, TabSessionLike>();
  const tabs = new Map<string, ReturnType<typeof createFakeTab>>();
  let seq = 0;

  const adapter: RelayAdapter = {
    getVersion: () => ({
      protocolVersion: '1.3',
      product: 'Chrome/156.0.0.0',
      revision: '',
      userAgent: 'Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36',
      jsVersion: '14.0.0',
    }),
    listTabs: () => [...tabs.values()],
    getTab: (id) => tabs.get(id),
    async createTab(url, browserContextId) {
      const id = `TAB_${++seq}`;
      const session = browserContextId
        ? (contextSessions.get(browserContextId) ?? defaultSession)
        : defaultSession;
      const tab = createFakeTab(id, browserContextId ?? null, session);
      if (url !== 'about:blank') {
        await tab.cdp.sendCommand('Page.navigate', { url });
      }
      tabs.set(id, tab);
      return tab;
    },
    closeTab(targetId) {
      const tab = tabs.get(targetId);
      if (!tab) return false;
      tab.close();
      tabs.delete(targetId);
      return true;
    },
    activateTab() {},
    createBrowserContext() {
      const id = `CTX_${++seq}`;
      contextSessions.set(id, createFakeSession());
      return id;
    },
    async disposeBrowserContext(id) {
      contextSessions.delete(id);
    },
    listBrowserContextIds: () => [...contextSessions.keys()],
    getSessionForContext: (id) => (id ? contextSessions.get(id) : defaultSession),
  };

  return { adapter, tabs };
}

async function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function sendCdp(
  ws: WebSocket,
  id: number,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const onMessage = (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (msg.id === id) {
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
    const payload: Record<string, unknown> = { id, method };
    if (params) payload.params = params;
    if (sessionId) payload.sessionId = sessionId;
    ws.send(JSON.stringify(payload));
  });
}

describe('CdpRelayServer', () => {
  test('enforces token authentication, writes 0600 descriptor, and removes it on close', async () => {
    const dataDir = createTempDir();
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-relay-1', adapter, dataDir });

    const descriptor = await relay.start();
    try {
      expect(descriptor.token).toHaveLength(64);
      expect(readRelayDescriptor(dataDir)).toEqual(descriptor);
      if (process.platform !== 'win32') {
        const mode = statSync(resolveRelayDescriptorPath(dataDir)).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Missing / wrong token is refused with 401.
      const unauth = await fetch(`http://127.0.0.1:${descriptor.port}/wrongtoken/health`);
      expect(unauth.status).toBe(401);

      const okHealth = await fetch(`${descriptor.endpoint}/health`);
      expect(okHealth.status).toBe(200);
      expect(await okHealth.json()).toEqual({ ok: true, instanceId: 'inst-relay-1' });

      // WebSocket upgrade with wrong token is refused.
      await expect(
        openWs(`ws://127.0.0.1:${descriptor.port}/${'0'.repeat(64)}/devtools/browser`),
      ).rejects.toThrow();
    } finally {
      await relay.close();
    }

    expect(existsSync(resolveRelayDescriptorPath(dataDir))).toBe(false);
  });

  test('isolates host window, refuses Browser.close and unknown methods, and translates browser/page CDP', async () => {
    const unknownMethods: string[] = [];
    const { adapter, tabs } = createFakeAdapter();
    const relay = new CdpRelayServer({
      instanceId: 'inst-relay-2',
      adapter,
      onUnknownMethod: (m) => unknownMethods.push(m),
    });

    const descriptor = await relay.start();
    const ws = await openWs(
      `ws://127.0.0.1:${descriptor.port}/${descriptor.token}/devtools/browser`,
    );

    try {
      // Browser.close must be refused.
      const closeRes = await sendCdp(ws, 1, 'Browser.close');
      expect(closeRes.error).toBeDefined();

      // Unknown method must be refused with -32601.
      const unknownRes = await sendCdp(ws, 2, 'Browser.nonExistentMethod');
      expect(unknownRes.error).toMatchObject({ code: -32601 });
      expect(unknownMethods).toEqual(['Browser.nonExistentMethod']);

      // Attaching to an unknown / host-window target id is refused.
      const badAttach = await sendCdp(ws, 3, 'Target.attachToTarget', {
        targetId: 'HOST_WINDOW_ID',
      });
      expect(badAttach.error).toBeDefined();

      // Direct page WS to host window is refused with 404.
      await expect(openWs(relay.getPageWebSocketUrl('HOST_WINDOW_ID'))).rejects.toThrow();

      // Create an embedded tab and attach to it.
      const created = await sendCdp(ws, 4, 'Target.createTarget', { url: 'https://example.com' });
      const targetId = (created.result as { targetId: string }).targetId;
      expect(targetId).toBe('TAB_1');

      const attached = await sendCdp(ws, 5, 'Target.attachToTarget', { targetId, flatten: true });
      const sessionId = (attached.result as { sessionId: string }).sessionId;

      // Forward a page command through the flat session.
      const evalRes = await sendCdp(ws, 6, 'Runtime.evaluate', { expression: '1+1' }, sessionId);
      expect(evalRes.result).toEqual({ result: { value: 'eval:1+1' } });

      // Direct page WebSocket (/devtools/page/<targetId>) for ChromeSession works.
      const pageWs = await openWs(relay.getPageWebSocketUrl(targetId));
      const directEval = await sendCdp(pageWs, 1, 'Runtime.evaluate', { expression: '2+2' });
      expect(directEval.result).toEqual({ result: { value: 'eval:2+2' } });

      // Debugger event reaches the direct page WebSocket.
      const eventPromise = new Promise<Record<string, unknown>>((resolve) => {
        pageWs.once('message', (raw) => resolve(JSON.parse(raw.toString())));
      });
      tabs.get(targetId)!.emitDebuggerEvent('Page.screencastFrame', { data: 'abc' });
      expect(await eventPromise).toEqual({
        method: 'Page.screencastFrame',
        params: { data: 'abc' },
      });
      pageWs.close();

      // Ephemeral browser context cookies stay isolated from default context.
      const ctxRes = await sendCdp(ws, 7, 'Target.createBrowserContext');
      const ctxId = (ctxRes.result as { browserContextId: string }).browserContextId;
      await sendCdp(ws, 8, 'Storage.setCookies', {
        browserContextId: ctxId,
        cookies: [{ name: 'eph', value: '1', url: 'https://example.com' }],
      });
      const ephCookies = await sendCdp(ws, 9, 'Storage.getCookies', { browserContextId: ctxId });
      expect((ephCookies.result as { cookies: unknown[] }).cookies).toHaveLength(1);
      const defCookies = await sendCdp(ws, 10, 'Storage.getCookies');
      expect((defCookies.result as { cookies: unknown[] }).cookies).toHaveLength(0);
    } finally {
      ws.close();
      await relay.close();
    }
  });
});
