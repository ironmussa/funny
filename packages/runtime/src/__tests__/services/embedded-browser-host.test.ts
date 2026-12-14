import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { okAsync } from 'neverthrow';
import type { Browser } from 'playwright';

import {
  embeddedProfileEndpoint,
  resolveDesktopRelayConfig,
  type BrowserHostLike,
} from '../../services/browser-automation/embedded-browser-host.js';
import { BrowserHostPool } from '../../services/browser-session/host-pool.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-embedded-host-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeHost(
  kind: 'embedded' | 'headless',
  desktopInstanceId?: string,
): BrowserHostLike {
  let alive = true;
  const fakeBrowser: Pick<Browser, 'contexts' | 'isConnected' | 'close'> = {
    contexts: () => [],
    isConnected: () => alive,
    close: async () => {
      alive = false;
    },
  };

  return {
    kind,
    desktopInstanceId,
    // SAFETY: unit test stub for BrowserHostPool only invokes `browser.contexts()` to attach audio hooks.
    browser: fakeBrowser as Browser,
    port: kind === 'embedded' ? 45123 : 9300,
    get alive() {
      return alive;
    },
    pageWebSocketUrl: (targetId) =>
      kind === 'embedded' ? `ws://127.0.0.1:45123/tok/devtools/page/${targetId}` : undefined,
    newTab: () =>
      okAsync({
        // SAFETY: newTab is not exercised by host-pool selection tests.
        page: {} as never,
        targetId: 'T1',
        ephemeralContext: null,
      }),
    closeTab: async () => {},
    shutdown: async () => {
      alive = false;
    },
  };
}

describe('resolveDesktopRelayConfig', () => {
  const token = 'a'.repeat(64);
  const endpoint = `http://127.0.0.1:45123/${token}`;

  const healthyFetch: typeof fetch = Object.assign(
    async () =>
      new Response(JSON.stringify({ ok: true, instanceId: 'inst-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    { preconnect: () => {} },
  );

  const failingFetch: typeof fetch = Object.assign(
    async () => {
      throw new Error('ECONNREFUSED');
    },
    { preconnect: () => {} },
  );

  test('resolves relay from FUNNY_DESKTOP_RELAY env var when healthy', async () => {
    const dir = createTempDir();
    const resolved = await resolveDesktopRelayConfig({
      env: { FUNNY_DESKTOP_RELAY: endpoint, FUNNY_DESKTOP_INSTANCE: 'inst-1' },
      dataDir: dir,
      fetchImpl: healthyFetch,
    });
    expect(resolved).toEqual({ endpoint, port: 45123, instanceId: 'inst-1' });
  });

  test('resolves relay from desktop-relay.json descriptor file when env vars are absent', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'desktop-relay.json'),
      JSON.stringify({
        version: 1,
        instanceId: 'inst-1',
        pid: 1234,
        endpoint,
        port: 45123,
        token,
      }),
      'utf8',
    );
    const resolved = await resolveDesktopRelayConfig({
      env: {},
      dataDir: dir,
      fetchImpl: healthyFetch,
    });
    expect(resolved).toEqual({ endpoint, port: 45123, instanceId: 'inst-1' });
  });

  test('returns null when disabled in desktop-settings.json, env, or sandbox runner', async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, 'desktop-settings.json'),
      JSON.stringify({ embeddedBrowserEnabled: false }),
      'utf8',
    );

    expect(
      await resolveDesktopRelayConfig({
        env: { FUNNY_DESKTOP_RELAY: endpoint, FUNNY_DESKTOP_INSTANCE: 'inst-1' },
        dataDir: dir,
        fetchImpl: healthyFetch,
      }),
    ).toBeNull();

    const freshDir = createTempDir();
    expect(
      await resolveDesktopRelayConfig({
        env: {
          FUNNY_DESKTOP_RELAY: endpoint,
          FUNNY_DESKTOP_INSTANCE: 'inst-1',
          FUNNY_SANDBOX: '1',
        },
        dataDir: freshDir,
        fetchImpl: healthyFetch,
      }),
    ).toBeNull();

    expect(
      await resolveDesktopRelayConfig({
        env: {
          FUNNY_DESKTOP_RELAY: endpoint,
          FUNNY_DESKTOP_INSTANCE: 'inst-1',
          FUNNY_EMBEDDED_BROWSER: '0',
        },
        dataDir: freshDir,
        fetchImpl: healthyFetch,
      }),
    ).toBeNull();
  });

  test('returns null when health probe fails', async () => {
    const dir = createTempDir();
    expect(
      await resolveDesktopRelayConfig({
        env: { FUNNY_DESKTOP_RELAY: endpoint, FUNNY_DESKTOP_INSTANCE: 'inst-1' },
        dataDir: dir,
        fetchImpl: failingFetch,
      }),
    ).toBeNull();
  });
});

describe('BrowserHostPool host selection and disconnect fallback', () => {
  test('selects embedded host when relay is healthy, and falls back to headless after desktop quits', async () => {
    let relayAvailable = true;
    let triggerEmbeddedExit: ((detail: string) => void) | null = null;
    const exitEvents: Array<{ userId: string; detail: string }> = [];

    const pool = new BrowserHostPool({
      onHostExit: (userId, detail) => exitEvents.push({ userId, detail }),
      pageAudioMuted: () => true,
      userHasSessions: () => true,
      resolveDesktopRelay: async () =>
        relayAvailable
          ? { endpoint: 'http://127.0.0.1:45123/tok', port: 45123, instanceId: 'inst-1' }
          : null,
      connectEmbeddedHost: async (target, onExit) => {
        triggerEmbeddedExit = onExit;
        return createFakeHost('embedded', target.instanceId);
      },
      launchHeadlessHost: async () => createFakeHost('headless'),
    });

    const first = await pool.hostFor('user-a');
    expect(first.kind).toBe('embedded');
    expect(first.desktopInstanceId).toBe('inst-1');

    // Simulate desktop app quitting during an embedded session.
    relayAvailable = false;
    triggerEmbeddedExit!('Desktop app disconnected');
    expect(exitEvents).toEqual([{ userId: 'user-a', detail: 'Desktop app disconnected' }]);

    // Next session opens on headless Chromium.
    const second = await pool.hostFor('user-a');
    expect(second.kind).toBe('headless');
    expect(second.desktopInstanceId).toBeUndefined();

    await pool.shutdownAll();
  });
});

describe('embedded host profiles per funny user', () => {
  test('regression: each user connects to their own profile path on the desktop relay', async () => {
    // All users shared the relay's default profile, so one user's site logins
    // were visible to another user on the same desktop app (#578).
    const endpoints: string[] = [];
    const pool = new BrowserHostPool({
      onHostExit: () => {},
      pageAudioMuted: () => true,
      userHasSessions: () => true,
      resolveDesktopRelay: async () => ({
        endpoint: 'http://127.0.0.1:45123/tok',
        port: 45123,
        instanceId: 'inst-1',
      }),
      connectEmbeddedHost: async (target) => {
        endpoints.push(target.endpoint);
        return createFakeHost('embedded', target.instanceId);
      },
      launchHeadlessHost: async () => createFakeHost('headless'),
    });

    await pool.hostFor('user-a');
    await pool.hostFor('user-b');

    expect(endpoints).toHaveLength(2);
    expect(endpoints[0]).toBe(embeddedProfileEndpoint('http://127.0.0.1:45123/tok', 'user-a'));
    expect(endpoints[1]).toBe(embeddedProfileEndpoint('http://127.0.0.1:45123/tok', 'user-b'));
    expect(endpoints[0]).not.toBe(endpoints[1]);
    await pool.shutdownAll();
  });

  test('the profile key is a stable digest that never carries the raw user id', () => {
    const endpoint = embeddedProfileEndpoint('http://127.0.0.1:1/tok/', 'user/../a b');
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:1\/tok\/profile\/[0-9a-f]{32}$/);
    expect(endpoint).toBe(embeddedProfileEndpoint('http://127.0.0.1:1/tok', 'user/../a b'));
    expect(endpoint).not.toContain('user');
  });
});

describe('host downloads', () => {
  test('the embedded host saves downloads in the user folder and reports them like headless', async () => {
    const sent: Array<[string, unknown]> = [];
    const listeners = new Map<string, (params: unknown) => void>();
    const cdp = {
      on: (method: string, fn: (params: unknown) => void) => listeners.set(method, fn),
      send: async (method: string, params: unknown) => {
        sent.push([method, params]);
        return {};
      },
      detach: async () => {},
    };
    const host = createFakeHost('embedded', 'inst-1');
    // SAFETY: the pool only calls `newBrowserCDPSession` on the host's browser for downloads.
    Object.assign(host.browser, { newBrowserCDPSession: async () => cdp });
    const events: Array<[string, unknown]> = [];
    const pool = new BrowserHostPool({
      onHostExit: () => {},
      pageAudioMuted: () => true,
      userHasSessions: () => true,
      onDownloadEvent: (userId, event) => events.push([userId, event]),
      downloadsDir: (userId) => join(mkdtempSync(join(tmpdir(), 'funny-pool-dl-')), userId),
      resolveDesktopRelay: async () => ({
        endpoint: 'http://127.0.0.1:1/tok',
        port: 1,
        instanceId: 'inst-1',
      }),
      connectEmbeddedHost: async () => host,
      launchHeadlessHost: async () => createFakeHost('headless'),
    });

    await pool.hostFor('user-a');
    const [method, params] = sent[0] ?? [];
    expect(method).toBe('Browser.setDownloadBehavior');
    expect(params).toMatchObject({ behavior: 'allowAndName', eventsEnabled: true });
    expect(JSON.stringify(params)).toContain('user-a');

    listeners.get('Browser.downloadWillBegin')?.({
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'a.csv',
      frameId: 'T',
    });
    expect(events).toEqual([
      ['user-a', { kind: 'begin', guid: 'g1', url: 'u', suggestedFilename: 'a.csv', frameId: 'T' }],
    ]);

    pool.cancelDownload('user-a', 'g1');
    await Promise.resolve();
    expect(sent.at(-1)).toEqual(['Browser.cancelDownload', { guid: 'g1' }]);
    await pool.shutdownAll();
  });
});
