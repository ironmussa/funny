import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  ProfileKey,
  RelayAdapter,
  RelayTab,
  TabSessionLike,
} from '../relay/types.js';
import { asProfileKey, DEFAULT_PROFILE_KEY } from '../relay/types.js';

/** A test profile key (always valid here). */
function key(raw: string): ProfileKey {
  const parsed = asProfileKey(raw);
  if (!parsed) throw new Error(`invalid profile key ${raw}`);
  return parsed;
}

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

function createFakeTab(
  targetId: string,
  browserContextId: string | null,
  session: TabSessionLike,
  profileKey: ProfileKey = DEFAULT_PROFILE_KEY,
) {
  let attached = false;
  let destroyed = false;
  let audioMuted = false;
  let url = 'about:blank';
  // Chromium's screencast on Electron's one debugger session per tab.
  let screencast: CdpPayload | null = null;
  const commands: Array<{ method: string; params: CdpPayload }> = [];
  const listeners: Array<
    (event: DebuggerEventLike, method: string, params: CdpPayload, sessionId: string) => void
  > = [];

  const dbg: DebuggerLike = {
    isAttached: () => attached,
    attach: () => {
      attached = true;
    },
    async sendCommand(method, params) {
      commands.push({ method, params: params ?? {} });
      if (method === 'Page.startScreencast') {
        if (screencast) throw new Error('Screencast is already active');
        screencast = params ?? {};
        return {};
      }
      if (method === 'Page.stopScreencast') {
        screencast = null;
        return {};
      }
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
    /** The settings of the tab's real screencast, or null when it is stopped. */
    screencast(): CdpPayload | null;
    audioMuted(): boolean;
    commands: typeof commands;
  } = {
    targetId,
    browserContextId,
    profileKey,
    cdp: dbg,
    session,
    getTitle: () => `Title ${targetId}`,
    getUrl: () => url,
    isDestroyed: () => destroyed,
    close: () => {
      destroyed = true;
    },
    setAudioMuted: (muted) => {
      audioMuted = muted;
    },
    audioMuted: () => audioMuted,
    screencast: () => screencast,
    commands,
    emitDebuggerEvent(method, params, childSessionId = '') {
      for (const listener of listeners) listener({}, method, params, childSessionId);
    },
  };

  return tab;
}

function createFakeAdapter() {
  const defaultSession = createFakeSession();
  const contextSessions = new Map<string, TabSessionLike>();
  const contextProfiles = new Map<string, string>();
  const profileSessions = new Map<string, TabSessionLike>();
  const sessionOf = (profileKey?: string) => {
    if (!profileKey || profileKey === 'default') return defaultSession;
    let s = profileSessions.get(profileKey);
    if (!s) {
      s = createFakeSession();
      profileSessions.set(profileKey, s);
    }
    return s;
  };
  const tabs = new Map<string, ReturnType<typeof createFakeTab>>();
  const downloadCalls: Array<{ behavior: string; downloadPath?: string; profileKey?: string }> = [];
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
    async createTab(url, browserContextId, profileKey) {
      const id = `TAB_${++seq}`;
      const session =
        (browserContextId ? contextSessions.get(browserContextId) : undefined) ??
        sessionOf(profileKey);
      const tab = createFakeTab(id, browserContextId ?? null, session, profileKey);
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
    createBrowserContext(profileKey) {
      const id = `CTX_${++seq}`;
      contextSessions.set(id, createFakeSession());
      contextProfiles.set(id, profileKey ?? 'default');
      return id;
    },
    async disposeBrowserContext(id) {
      contextSessions.delete(id);
    },
    cancelDownload: (guid, profileKey) => guid === `${profileKey}-guid`,
    setDownloadBehavior(behavior, downloadPath, profileKey) {
      downloadCalls.push({ behavior, downloadPath, profileKey });
    },
    listBrowserContextIds: (profileKey) =>
      [...contextSessions.keys()].filter(
        (id) => profileKey === undefined || contextProfiles.get(id) === profileKey,
      ),
    getSessionForContext: (id, profileKey) =>
      id ? contextSessions.get(id) : sessionOf(profileKey),
  };

  return { adapter, tabs, downloadCalls };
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

  test('regression: writes the descriptor in extra dirs and removes only its own on close', async () => {
    // In dev mode the app ran with its own FUNNY_DATA_DIR and the runner never
    // saw the descriptor, so agents fell back to headless Chromium.
    const dataDir = createTempDir();
    const runnerDir = createTempDir();
    const takenOverDir = createTempDir();
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({
      instanceId: 'inst-relay-dev',
      adapter,
      dataDir,
      extraDescriptorDirs: [runnerDir, takenOverDir],
    });
    const descriptor = await relay.start();
    try {
      expect(readRelayDescriptor(runnerDir)).toEqual(descriptor);
      expect(readRelayDescriptor(takenOverDir)).toEqual(descriptor);
      // Another desktop instance takes over this directory meanwhile.
      writeFileSync(
        resolveRelayDescriptorPath(takenOverDir),
        JSON.stringify({ ...descriptor, instanceId: 'other-instance' }),
      );
    } finally {
      await relay.close();
    }
    expect(existsSync(resolveRelayDescriptorPath(runnerDir))).toBe(false);
    expect(readRelayDescriptor(takenOverDir)?.instanceId).toBe('other-instance');
  });

  test('regression: the runner mutes the whole tab natively, without sending it to the page', async () => {
    const { adapter, tabs } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-relay-audio', adapter });
    const descriptor = await relay.start();
    const { targetId } = await adapter.createTab('about:blank', undefined, DEFAULT_PROFILE_KEY);
    const tab = tabs.get(targetId)!;
    const ws = await openWs(
      `ws://127.0.0.1:${descriptor.port}/${descriptor.token}/devtools/page/${targetId}`,
    );
    try {
      expect(await sendCdp(ws, 1, 'Funny.setAudioMuted', { muted: true })).toEqual({
        id: 1,
        result: {},
      });
      expect(tab.audioMuted()).toBe(true);
      await sendCdp(ws, 2, 'Funny.setAudioMuted', { muted: false });
      expect(tab.audioMuted()).toBe(false);
      expect((await sendCdp(ws, 3, 'Funny.setAudioMuted', {})).error).toBeDefined();
      expect(tab.commands.some((c) => c.method === 'Funny.setAudioMuted')).toBe(false);
    } finally {
      ws.close();
      await relay.close();
    }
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

      // Debugger event reaches the direct page WebSocket that runs a screencast.
      await sendCdp(pageWs, 2, 'Page.startScreencast', { format: 'jpeg' });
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

  test('regression: a profile path sees only its own tabs, contexts and cookies', async () => {
    // Every funny user on one desktop app shared one persistent profile (#578):
    // a connection now names its profile and never reaches another one's tabs.
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-profiles', adapter });
    const descriptor = await relay.start();
    const base = `ws://127.0.0.1:${descriptor.port}/${descriptor.token}`;
    const alice = await openWs(`${base}/profile/alice/devtools/browser`);
    const bob = await openWs(`${base}/profile/bob/devtools/browser`);
    try {
      const created = await sendCdp(alice, 1, 'Target.createTarget', { url: 'https://a.test' });
      const targetId = (created.result as { targetId: string }).targetId;

      const aliceTargets = await sendCdp(alice, 2, 'Target.getTargets');
      const bobTargets = await sendCdp(bob, 2, 'Target.getTargets');
      expect((aliceTargets.result as { targetInfos: unknown[] }).targetInfos).toHaveLength(1);
      expect((bobTargets.result as { targetInfos: unknown[] }).targetInfos).toHaveLength(0);

      const bobAttach = await sendCdp(bob, 3, 'Target.attachToTarget', { targetId });
      expect(bobAttach.error).toBeDefined();
      const bobClose = await sendCdp(bob, 4, 'Target.closeTarget', { targetId });
      expect((bobClose.result as { success: boolean }).success).toBe(false);

      const bobList = await fetch(`${descriptor.endpoint}/profile/bob/json/list`);
      expect(await bobList.json()).toEqual([]);
      const aliceList = (await (
        await fetch(`${descriptor.endpoint}/profile/alice/json/list`)
      ).json()) as Array<{ id: string; webSocketDebuggerUrl: string }>;
      expect(aliceList.map((t) => t.id)).toEqual([targetId]);
      expect(aliceList[0]!.webSocketDebuggerUrl).toContain('/profile/alice/devtools/page/');

      // Neither another profile's page socket nor the default profile reaches it.
      await expect(openWs(`${base}/profile/bob/devtools/page/${targetId}`)).rejects.toThrow();
      await expect(openWs(`${base}/devtools/page/${targetId}`)).rejects.toThrow();

      // Cookies of the persistent profile are the profile's own.
      await sendCdp(alice, 5, 'Storage.setCookies', {
        cookies: [{ name: 'sid', value: 'alice', domain: 'a.test', path: '/' }],
      });
      const bobCookies = await sendCdp(bob, 6, 'Storage.getCookies');
      expect((bobCookies.result as { cookies: unknown[] }).cookies).toEqual([]);

      // A context one profile made is not another's.
      const ctx = await sendCdp(alice, 7, 'Target.createBrowserContext');
      const contextId = (ctx.result as { browserContextId: string }).browserContextId;
      const bobContexts = await sendCdp(bob, 8, 'Target.getBrowserContexts');
      expect((bobContexts.result as { browserContextIds: string[] }).browserContextIds).toEqual([]);
      const bobInCtx = await sendCdp(bob, 9, 'Target.createTarget', {
        url: 'about:blank',
        browserContextId: contextId,
      });
      expect(bobInCtx.error).toBeDefined();
    } finally {
      alice.close();
      bob.close();
      await relay.close();
    }
  });

  test('a malformed profile key is refused', async () => {
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-bad-profile', adapter });
    const descriptor = await relay.start();
    try {
      const res = await fetch(`${descriptor.endpoint}/profile/..%2Fx/json/list`);
      expect(res.status).toBe(401);
    } finally {
      await relay.close();
    }
  });

  test('regression: download behavior and tab ends stay within a profile', async () => {
    // A connection set the download folder of every profile, and a closed tab's
    // end reached other profiles' connections on the tab's second notice.
    const { adapter, downloadCalls } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-profile-events', adapter });
    const descriptor = await relay.start();
    const base = `ws://127.0.0.1:${descriptor.port}/${descriptor.token}`;
    const alice = await openWs(`${base}/profile/alice/devtools/browser`);
    const bob = await openWs(`${base}/profile/bob/devtools/browser`);
    const bobEvents: string[] = [];
    bob.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { method?: string };
      if (msg.method) bobEvents.push(msg.method);
    });
    try {
      await sendCdp(alice, 1, 'Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: '/tmp/alice-downloads',
      });
      expect(downloadCalls).toEqual([
        { behavior: 'allow', downloadPath: '/tmp/alice-downloads', profileKey: 'alice' },
      ]);

      await sendCdp(bob, 1, 'Target.setDiscoverTargets', { discover: true });
      const created = await sendCdp(alice, 2, 'Target.createTarget', { url: 'https://a.test' });
      const targetId = (created.result as { targetId: string }).targetId;
      await sendCdp(alice, 3, 'Target.closeTarget', { targetId });
      // The tab's own `destroyed` event announces its end a second time.
      relay.notifyTabDestroyed(targetId, key('alice'));
      await sendCdp(bob, 2, 'Target.getTargets');

      expect(bobEvents).not.toContain('Target.targetCreated');
      expect(bobEvents).not.toContain('Target.targetDestroyed');
    } finally {
      alice.close();
      bob.close();
      await relay.close();
    }
  });

  test('download events reach only the connections of their profile that asked for them', async () => {
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-downloads', adapter });
    const descriptor = await relay.start();
    const base = `ws://127.0.0.1:${descriptor.port}/${descriptor.token}`;
    const alice = await openWs(`${base}/profile/alice/devtools/browser`);
    const bob = await openWs(`${base}/profile/bob/devtools/browser`);
    const events: Record<string, Array<Record<string, unknown>>> = { alice: [], bob: [] };
    for (const [name, ws] of [
      ['alice', alice],
      ['bob', bob],
    ] as const) {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.method) events[name]!.push(msg);
      });
    }
    try {
      const attached = await sendCdp(alice, 1, 'Target.attachToBrowserTarget');
      const browserSession = (attached.result as { sessionId: string }).sessionId;
      await sendCdp(
        alice,
        2,
        'Browser.setDownloadBehavior',
        { behavior: 'allowAndName', downloadPath: '/d', eventsEnabled: true },
        browserSession,
      );
      await sendCdp(bob, 1, 'Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        downloadPath: '/d',
        eventsEnabled: true,
      });

      relay.broadcastDownloadEvent(key('alice'), 'Browser.downloadWillBegin', {
        guid: 'g1',
        url: 'u',
        suggestedFilename: 'a.csv',
      });
      await sendCdp(alice, 3, 'Target.getTargets');
      await sendCdp(bob, 2, 'Target.getTargets');

      expect(events.alice).toEqual([
        {
          sessionId: browserSession,
          method: 'Browser.downloadWillBegin',
          params: { guid: 'g1', url: 'u', suggestedFilename: 'a.csv' },
        },
      ]);
      expect(events.bob).toEqual([]);
    } finally {
      alice.close();
      bob.close();
      await relay.close();
    }
  });

  test("a connection cancels its own profile's downloads only", async () => {
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-cancel', adapter });
    const descriptor = await relay.start();
    const alice = await openWs(
      `ws://127.0.0.1:${descriptor.port}/${descriptor.token}/profile/alice/devtools/browser`,
    );
    try {
      const cancel = (id: number, guid: string) =>
        sendCdp(alice, id, 'Browser.cancelDownload', { guid });
      expect(await cancel(1, 'alice-guid')).toMatchObject({ result: {} });
      expect(await cancel(2, 'bob-guid')).toMatchObject({ error: { code: -32000 } });
    } finally {
      alice.close();
      await relay.close();
    }
  });

  test('regression: a tab closed while loading is never announced, and its end reaches only its profile', async () => {
    // Its end used to depend on announceTab having recorded the profile: a tab
    // closed before that was never reported, and left an orphan entry (#585).
    const { adapter } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-closing', adapter });
    const descriptor = await relay.start();
    const base = `ws://127.0.0.1:${descriptor.port}/${descriptor.token}`;
    const alice = await openWs(`${base}/profile/alice/devtools/browser`);
    const bob = await openWs(`${base}/profile/bob/devtools/browser`);
    const seen: Record<string, string[]> = { alice: [], bob: [] };
    for (const [name, ws] of [
      ['alice', alice],
      ['bob', bob],
    ] as const) {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { method?: string };
        if (msg.method) seen[name]!.push(msg.method);
      });
    }
    try {
      await sendCdp(alice, 1, 'Target.setDiscoverTargets', { discover: true });
      await sendCdp(bob, 1, 'Target.setDiscoverTargets', { discover: true });
      const loading = createFakeTab('LOADING', null, createFakeSession(), key('alice'));
      loading.close();
      relay.announceTab(loading);
      relay.notifyTabDestroyed('LOADING', key('alice'));
      await sendCdp(alice, 2, 'Target.getTargets');
      await sendCdp(bob, 2, 'Target.getTargets');

      expect(seen.alice).toEqual(['Target.targetDestroyed']);
      expect(seen.bob).toEqual([]);
    } finally {
      alice.close();
      bob.close();
      await relay.close();
    }
  });

  test('a popup names the tab that opened it, so the runner follows it (openspec agent-browser-engine, 7.4)', async () => {
    const { adapter, tabs } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-popup', adapter });
    const descriptor = await relay.start();
    const base = `ws://127.0.0.1:${descriptor.port}/${descriptor.token}`;
    const alice = await openWs(`${base}/profile/alice/devtools/browser`);
    const created: Array<Record<string, unknown>> = [];
    alice.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as {
        method?: string;
        params?: { targetInfo?: Record<string, unknown> };
      };
      if (msg.method === 'Target.targetCreated' && msg.params?.targetInfo) {
        created.push(msg.params.targetInfo);
      }
    });
    try {
      await sendCdp(alice, 1, 'Target.setDiscoverTargets', { discover: true });
      const popup = {
        ...createFakeTab('POPUP', null, createFakeSession(), key('alice')),
        openerId: 'OPENER',
      };
      tabs.set('POPUP', popup);
      relay.announceTab(popup);
      await sendCdp(alice, 2, 'Target.getTargets');
      expect(created.find((t) => t.targetId === 'POPUP')).toMatchObject({ openerId: 'OPENER' });
    } finally {
      alice.close();
      await relay.close();
    }
  });

  test('regression: every client of a tab has its own screencast, as on Chromium', async () => {
    const { adapter, tabs } = createFakeAdapter();
    const relay = new CdpRelayServer({ instanceId: 'inst-screencast', adapter });
    const descriptor = await relay.start();
    const browser = await openWs(
      `ws://127.0.0.1:${descriptor.port}/${descriptor.token}/devtools/browser`,
    );
    const created = await sendCdp(browser, 1, 'Target.createTarget', { url: 'https://a.test' });
    const targetId = (created.result as { targetId: string }).targetId;
    const tab = tabs.get(targetId)!;
    const frames = new Map<WebSocket, number>();
    const watchFrames = (ws: WebSocket) => {
      frames.set(ws, 0);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { method?: string };
        if (msg.method === 'Page.screencastFrame') frames.set(ws, (frames.get(ws) ?? 0) + 1);
      });
    };
    // The agent's flat session, which never screencasts.
    const attached = await sendCdp(browser, 2, 'Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const agentSession = (attached.result as { sessionId: string }).sessionId;
    watchFrames(browser);

    // The runner's panel client, then the client a re-attach opens before closing it.
    const oldPanel = await openWs(relay.getPageWebSocketUrl(targetId));
    watchFrames(oldPanel);
    expect((await sendCdp(oldPanel, 1, 'Page.startScreencast', { maxWidth: 800 })).error).toBe(
      undefined,
    );
    const newPanel = await openWs(relay.getPageWebSocketUrl(targetId));
    watchFrames(newPanel);

    try {
      // Was "Screencast is already active": the debugger session is shared.
      const started = await sendCdp(newPanel, 1, 'Page.startScreencast', { maxWidth: 400 });
      expect(started.error).toBeUndefined();
      expect(tab.screencast()).toEqual({ maxWidth: 400 });

      // The old client leaves without stopping: the new one keeps its frames.
      oldPanel.close();
      await Bun.sleep(20);
      expect(tab.screencast()).toEqual({ maxWidth: 400 });
      tab.emitDebuggerEvent('Page.screencastFrame', { data: 'f1', sessionId: 1 });
      await sendCdp(newPanel, 2, 'Runtime.evaluate', { expression: 'sync' });
      expect(frames.get(newPanel)).toBe(1);
      // Only clients that run a screencast get frames.
      expect(frames.get(browser)).toBe(0);

      // A settings change (stop + start, as `ChromeSession.setScreencast`) applies.
      await sendCdp(newPanel, 3, 'Page.stopScreencast');
      const changed = await sendCdp(newPanel, 4, 'Page.startScreencast', { maxWidth: 1280 });
      expect(changed.error).toBeUndefined();
      expect(tab.screencast()).toEqual({ maxWidth: 1280 });

      // Each frame reaches Chromium's ack once, whoever acknowledges it.
      await sendCdp(browser, 3, 'Page.startScreencast', { maxWidth: 1280 }, agentSession);
      tab.emitDebuggerEvent('Page.screencastFrame', { data: 'f2', sessionId: 2 });
      await sendCdp(newPanel, 5, 'Page.screencastFrameAck', { sessionId: 2 });
      await sendCdp(browser, 4, 'Page.screencastFrameAck', { sessionId: 2 }, agentSession);
      expect(tab.commands.filter((c) => c.method === 'Page.screencastFrameAck')).toEqual([
        { method: 'Page.screencastFrameAck', params: { sessionId: 2 } },
      ]);

      // Starting twice on the same client still fails, as on Chromium.
      const twice = await sendCdp(newPanel, 6, 'Page.startScreencast', { maxWidth: 1280 });
      expect(twice.error).toMatchObject({ message: 'Screencast is already active' });

      // The real screencast stops once no client wants it.
      await sendCdp(browser, 5, 'Target.detachFromTarget', { sessionId: agentSession });
      expect(tab.screencast()).not.toBeNull();
      newPanel.close();
      await Bun.sleep(20);
      expect(tab.screencast()).toBeNull();
    } finally {
      browser.close();
      await relay.close();
    }
  });
});
