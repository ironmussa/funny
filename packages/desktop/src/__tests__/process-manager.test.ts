import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildDesktopChildEnvs,
  loadOrCreateRunnerAuthSecret,
  loadSavedEnv,
  parseEnvFile,
} from '../env-bootstrap.js';
import { DesktopProcessManager, resolveServerBinaryPath } from '../process-manager.js';

const tempDirs: string[] = [];

function createTempDir(prefix = 'funny-desktop-proc-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen({ host: '127.0.0.1', port: 0 }, () => {
      const addr = srv.address() as AddressInfo;
      srv.close(() => resolvePort(addr.port));
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('env-bootstrap', () => {
  test('parses .env files, ignores team keys, and preserves existing env vars', () => {
    expect(parseEnvFile('# comment\nFOO="bar"\nBAZ=\'qux\'\nPLAIN=123\n')).toEqual({
      FOO: 'bar',
      BAZ: 'qux',
      PLAIN: '123',
    });

    const dir = createTempDir();
    writeFileSync(
      join(dir, '.env'),
      'CUSTOM_VAR=from-file\nOVERRIDE_ME=from-file\nTEAM_SERVER_URL=https://ignored.example\n',
      'utf8',
    );

    const env = loadSavedEnv(dir, { OVERRIDE_ME: 'from-process' });
    expect(env.CUSTOM_VAR).toBe('from-file');
    expect(env.OVERRIDE_ME).toBe('from-process');
    expect(env.TEAM_SERVER_URL).toBeUndefined();
  });

  test('generates and reuses a 0600 runner-auth-secret and builds server/runner envs', () => {
    const dir = createTempDir();
    const secret1 = loadOrCreateRunnerAuthSecret(dir);
    const secret2 = loadOrCreateRunnerAuthSecret(dir);
    expect(secret1).toHaveLength(64);
    expect(secret2).toBe(secret1);

    if (process.platform !== 'win32') {
      const mode = statSync(join(dir, 'runner-auth-secret')).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const { serverEnv, runnerEnv } = buildDesktopChildEnvs({
      dataDir: dir,
      port: 4123,
      baseEnv: {},
    });
    expect(serverEnv.FUNNY_STANDALONE_ROLE).toBe('server');
    expect(serverEnv.HOST).toBe('127.0.0.1');
    expect(serverEnv.PORT).toBe('4123');
    expect(serverEnv.RUNNER_AUTH_SECRET).toBe(secret1);

    expect(runnerEnv.FUNNY_STANDALONE_ROLE).toBe('runtime');
    expect(runnerEnv.TEAM_SERVER_URL).toBe('http://127.0.0.1:4123');
    expect(runnerEnv.RUNNER_AUTH_SECRET).toBe(secret1);
  });
});

describe('DesktopProcessManager', () => {
  function writeFakeBinaryScript(dir: string): string {
    const scriptPath = join(dir, 'fake-funny.ts');
    writeFileSync(
      scriptPath,
      `
const role = process.env.FUNNY_STANDALONE_ROLE;
if (role === 'server') {
  const port = Number(process.env.PORT);
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/health') return new Response(JSON.stringify({ ok: true }));
      return new Response('<html><body>funny client</body></html>', {
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  console.log('fake-server-ready:' + srv.port);
  process.on('SIGTERM', () => { srv.stop(); process.exit(0); });
} else if (role === 'runtime') {
  console.log('fake-runner-started:' + process.env.TEAM_SERVER_URL);
  setInterval(() => {}, 10_000);
  process.on('SIGTERM', () => process.exit(0));
}
`,
      'utf8',
    );
    return scriptPath;
  }

  test('starts server + local runner and stops both cleanly on stop()', async () => {
    const dir = createTempDir();
    const scriptPath = writeFakeBinaryScript(dir);
    const port = await getFreePort();
    const logs: string[] = [];

    const pm = new DesktopProcessManager({
      binaryPath: process.execPath,
      binaryArgs: [scriptPath],
      dataDir: dir,
      port,
      startLocalRunner: true,
      baseEnv: {},
    });

    await pm.start({
      onOutput: (chunk) => logs.push(chunk),
      onUnexpectedExit: () => {},
    });

    expect(pm.isServerRunning()).toBe(true);
    expect(pm.isRunnerRunning()).toBe(true);

    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain('funny client');

    await pm.stop();
    expect(pm.isServerRunning()).toBe(false);
    expect(pm.isRunnerRunning()).toBe(false);
  });

  test('skips local runner when startLocalRunner is false', async () => {
    const dir = createTempDir();
    const scriptPath = writeFakeBinaryScript(dir);
    const port = await getFreePort();

    const pm = new DesktopProcessManager({
      binaryPath: process.execPath,
      binaryArgs: [scriptPath],
      dataDir: dir,
      port,
      startLocalRunner: false,
      baseEnv: {},
    });

    await pm.start({
      onOutput: () => {},
      onUnexpectedExit: () => {},
    });

    expect(pm.isServerRunning()).toBe(true);
    expect(pm.isRunnerRunning()).toBe(false);
    await pm.stop();
  });

  test('resolves packaged and unpackaged server binary paths per platform', () => {
    expect(
      resolveServerBinaryPath({
        isPackaged: true,
        resourcesPath: '/opt/funny/resources',
        appDir: '/app',
        platform: 'linux',
      }),
    ).toBe('/opt/funny/resources/server/funny');

    expect(
      resolveServerBinaryPath({
        isPackaged: false,
        appDir: '/repo/packages/desktop',
        platform: 'win32',
      }),
    ).toBe('/repo/packages/desktop/resources/server/funny.exe');
  });

  const compiledBinary = resolve(
    import.meta.dir,
    '..',
    '..',
    'resources',
    'server',
    process.platform === 'win32' ? 'funny.exe' : 'funny',
  );

  test.if(existsSync(compiledBinary))(
    'compiled server/runner binary answers /api/health, serves client bundle offline, and connects local runner',
    async () => {
      const home = createTempDir('funny-desktop-compiled-');
      const dataDir = join(home, '.funny');
      const port = await getFreePort();
      const grpcPort = await getFreePort();
      const logs: string[] = [];

      const pm = new DesktopProcessManager({
        binaryPath: compiledBinary,
        dataDir,
        port,
        startLocalRunner: true,
        healthTimeoutMs: 30_000,
        baseEnv: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CI: 'true',
          RUNNER_GRPC_PORT: String(grpcPort),
        },
      });

      try {
        await pm.start({
          onOutput: (chunk) => logs.push(chunk),
          onUnexpectedExit: () => {},
        });

        const health = await fetch(`http://127.0.0.1:${port}/api/health`);
        expect(health.ok).toBe(true);

        const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
        expect(htmlRes.ok).toBe(true);
        const html = await htmlRes.text();
        expect(html).toContain('<div id="root">');

        // Verify a built static asset referenced by index.html is served offline.
        const assetMatch = html.match(/\/assets\/[^"']+\.js/);
        expect(assetMatch).not.toBeNull();
        const assetRes = await fetch(`http://127.0.0.1:${port}${assetMatch![0]}`);
        expect(assetRes.ok).toBe(true);

        expect(pm.isRunnerRunning()).toBe(true);
      } finally {
        await pm.stop();
      }
    },
    45_000,
  );
});
