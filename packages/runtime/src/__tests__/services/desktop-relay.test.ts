import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  embeddedProfileEndpoint,
  probeDesktopRelay,
} from '../../services/browser-automation/desktop-relay.js';

async function resolveDesktopRelayConfig(opts: Parameters<typeof probeDesktopRelay>[0]) {
  return (await probeDesktopRelay(opts)).target;
}

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-desktop-relay-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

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

describe('resolveDesktopRelayConfig', () => {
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

describe('probeDesktopRelay says why the desktop browser is not used', () => {
  test('regression: no descriptor in the runner data dir names the path it looked in', async () => {
    // Electron ran with another FUNNY_DATA_DIR, so its desktop-relay.json was
    // not where the runner looked; the agent only saw a headless Chromium crash.
    const dir = createTempDir();
    const probe = await probeDesktopRelay({ env: {}, dataDir: dir, fetchImpl: failingFetch });
    expect(probe.target).toBeNull();
    expect(probe.target ? '' : probe.reason).toContain(join(dir, 'desktop-relay.json'));
  });

  test('names the switch, the sandbox, the settings and an unreachable relay', async () => {
    const dir = createTempDir();
    const reasonOf = async (env: NodeJS.ProcessEnv, fetchImpl = healthyFetch) => {
      const probe = await probeDesktopRelay({ env, dataDir: dir, fetchImpl });
      return probe.target ? null : probe.reason;
    };
    const relayEnv = { FUNNY_DESKTOP_RELAY: endpoint, FUNNY_DESKTOP_INSTANCE: 'inst-1' };
    expect(await reasonOf({ ...relayEnv, FUNNY_EMBEDDED_BROWSER: '0' })).toContain(
      'FUNNY_EMBEDDED_BROWSER=0',
    );
    expect(await reasonOf({ ...relayEnv, FUNNY_SANDBOX: '1' })).toContain('sandbox');
    expect(await reasonOf(relayEnv, failingFetch)).toContain('did not answer');
    expect(await reasonOf({ ...relayEnv, FUNNY_DESKTOP_RELAY: 'http://example.com/x' })).toContain(
      '127.0.0.1',
    );
    writeFileSync(
      join(dir, 'desktop-settings.json'),
      JSON.stringify({ embeddedBrowserEnabled: false }),
      'utf8',
    );
    expect(await reasonOf(relayEnv)).toContain('turned off');
  });
});

describe('desktop app profiles per funny user', () => {
  test('regression: each user has their own profile path on the desktop relay', () => {
    // All users shared the relay's default profile, so one user's site logins
    // were visible to another user on the same desktop app (#578).
    const relay = 'http://127.0.0.1:45123/tok';
    expect(embeddedProfileEndpoint(relay, 'user-a')).not.toBe(
      embeddedProfileEndpoint(relay, 'user-b'),
    );
  });

  test('the profile key is a stable digest that never carries the raw user id', () => {
    const endpoint = embeddedProfileEndpoint('http://127.0.0.1:1/tok/', 'user/../a b');
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:1\/tok\/profile\/[0-9a-f]{32}$/);
    expect(endpoint).toBe(embeddedProfileEndpoint('http://127.0.0.1:1/tok', 'user/../a b'));
    expect(endpoint).not.toContain('user');
  });
});
