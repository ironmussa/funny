import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  clientUrl,
  formatInstanceRecord,
  instanceName,
  ownershipProblem,
  parseCliArgs,
  parseEnvFile,
  parseInstanceRecord,
  planInstanceEnv,
  portsProblem,
  publicOrigin,
  reservedPortClashes,
  reservedPorts,
  startupLines,
} from '../dev-instance/plan';
import { ensureRunnerSecret } from '../dev-instance/runner-secret';

const ports = { server: 5010, runner: 3010, client: 5180, grpc: 50060 };

describe('the ports of the main funny', () => {
  test('are its .env ports plus funny defaults', () => {
    const reserved = reservedPorts({ PORT: '5002', RUNNER_PORT: '3003', RUNNER_GRPC_PORT: 'x' });
    expect([...reserved].sort((a, b) => a - b)).toEqual([3001, 3003, 5002, 5173, 50051]);
  });

  test('a plan that takes one of them names the role', () => {
    const reserved = reservedPorts({ PORT: '5010' });
    expect(reservedPortClashes(ports, reserved)).toEqual(['server']);
    expect(reservedPortClashes(ports, reservedPorts({}))).toEqual([]);
  });
});

describe('the environment of an instance', () => {
  const base = {
    PORT: '5002',
    RUNNER_PORT: '3003',
    TEAM_SERVER_URL: 'http://127.0.0.1:5002',
    RUNNER_GRPC_ENDPOINT: '127.0.0.1:50051',
    CORS_ORIGIN: 'http://localhost:5173',
    DATABASE_URL: 'postgres://main',
    DB_HOST: 'main-db',
    ADMIN_PASSWORD: 'Secret123456',
    FUNNY_LOOPBACK_RUNNER_USERNAME: 'admin',
  };
  const inherited = {
    PATH: '/usr/bin',
    HOME: '/home/me',
    FUNNY_THREAD_ID: 't-1',
    FUNNY_HOST_RUNNER_PORT: '3003',
    FUNNY_DATA_DIR: '/home/me/.funny',
    CLAUDECODE: '1',
    PORT: '9999',
  };
  const env = planInstanceEnv({
    name: 'x',
    inherited: { ...inherited, FUNNY_INSTANCE: 'caller' },
    base,
    ports,
    dataDir: '/home/me/.funny-dev/x',
  });

  test('points every process at the instance, never the main funny', () => {
    expect(env).toMatchObject({
      FUNNY_DATA_DIR: '/home/me/.funny-dev/x',
      DB_MODE: 'sqlite',
      PORT: '5010',
      VITE_SERVER_PORT: '5010',
      VITE_PORT: '5180',
      VITE_CACHE_DIR: '/home/me/.funny-dev/x/vite-cache',
      RUNNER_PORT: '3010',
      RUNNER_GRPC_PORT: '50060',
      RUNNER_GRPC_ENDPOINT: '127.0.0.1:50060',
      TEAM_SERVER_URL: 'http://127.0.0.1:5010',
      BETTER_AUTH_BASE_URL: 'http://localhost:5010',
    });
  });

  test('names the instance to every process, so it writes to its own Abbacchio channels', () => {
    expect(env.FUNNY_INSTANCE).toBe('x');
    expect(env.VITE_FUNNY_INSTANCE).toBe('x');
  });

  test('drops the main database and origins, keeps the rest of .env', () => {
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.DB_HOST).toBeUndefined();
    expect(env.CORS_ORIGIN).toBeUndefined();
    expect(env.ADMIN_PASSWORD).toBe('Secret123456');
    expect(env.FUNNY_LOOPBACK_RUNNER_USERNAME).toBe('admin');
  });

  test('takes the system variables of the caller but not its funny or Claude ones', () => {
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/home/me');
    expect(env.FUNNY_THREAD_ID).toBeUndefined();
    expect(env.FUNNY_HOST_RUNNER_PORT).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
  });

  test('opens over https when the client does', () => {
    expect(clientUrl({ VITE_HTTPS: 'true' }, ports)).toBe('https://localhost:5180');
    expect(clientUrl({}, ports)).toBe('http://localhost:5180');
  });
});

describe('the runner of an instance', () => {
  const plan = (base: Record<string, string>) =>
    planInstanceEnv({ name: 'x', inherited: {}, base, ports, dataDir: '/d' });

  test('is linked to the account the server creates when no .env names one', () => {
    expect(plan({}).FUNNY_LOOPBACK_RUNNER_USERNAME).toBe('admin');
    expect(plan({ ADMIN_USERNAME: 'root' }).FUNNY_LOOPBACK_RUNNER_USERNAME).toBe('root');
  });

  test('gets a secret that only its user reads and that survives a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dev-instance-'));
    try {
      const secret = ensureRunnerSecret(dir);
      expect(secret).toMatch(/^[0-9a-f]{64}$/);
      expect(ensureRunnerSecret(dir)).toBe(secret);
      expect(statSync(join(dir, 'runner-auth-secret')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe('an instance behind a public HTTPS proxy', () => {
  const input = {
    name: 'x',
    inherited: { DEV_PUBLIC_URL: 'https://caller.example.com' },
    base: {
      VITE_HTTPS: 'true',
      CORS_ORIGIN: 'http://localhost:5173',
      DEV_PUBLIC_URL: 'https://main.example.com',
      RUNNER_PUBLIC_MEDIA_URL: 'http://127.0.0.1:3003',
    },
    ports,
    dataDir: '/d',
  };

  test('signs in and accepts requests on the public origin, over plain HTTP to Vite', () => {
    const env = planInstanceEnv({ ...input, publicUrl: 'https://dev.example.com' });
    expect(env).toMatchObject({
      BETTER_AUTH_BASE_URL: 'https://dev.example.com',
      CORS_ORIGIN: 'https://dev.example.com',
      DEV_PUBLIC_URL: 'https://dev.example.com',
      VITE_HTTPS: 'false',
      TEAM_SERVER_URL: 'http://127.0.0.1:5010',
    });
    expect(clientUrl(env, ports)).toBe('http://localhost:5180');
  });

  test('offers no loopback media address to a remote browser', () => {
    const env = planInstanceEnv({ ...input, publicUrl: 'https://dev.example.com' });
    expect(env.RUNNER_PUBLIC_MEDIA_URL).toBe('');
  });

  test('changes nothing without --public-url, whoever else names one', () => {
    const env = planInstanceEnv(input);
    expect(env.BETTER_AUTH_BASE_URL).toBe('http://localhost:5010');
    expect(env.CORS_ORIGIN).toBeUndefined();
    expect(env.DEV_PUBLIC_URL).toBeUndefined();
    expect(env.VITE_HTTPS).toBe('true');
    expect(env.RUNNER_PUBLIC_MEDIA_URL).toBe('http://127.0.0.1:3010');
  });

  test('is an https origin, with nothing after the host', () => {
    expect(publicOrigin('https://Dev.example.com/')).toBe('https://dev.example.com');
    for (const raw of [
      'http://dev.example.com',
      'dev.example.com',
      'https://dev.example.com/app',
      'https://dev.example.com/?a=1',
      'https://me:pw@dev.example.com',
    ]) {
      expect(() => publicOrigin(raw)).toThrow('https origin');
    }
  });
});

describe('an instance name', () => {
  test('becomes a safe folder name', () => {
    expect(instanceName('Feat/Client Header')).toBe('feat-client-header');
    expect(() => instanceName('..')).toThrow();
    expect(() => instanceName('///')).toThrow();
  });
});

describe('a .env file', () => {
  test('is read like the dev scripts read it', () => {
    const env = parseEnvFile(
      [
        '# comment',
        'export A=1',
        'B="two words"',
        "C='x # y'",
        'D=plain # trailing comment',
        'not a line',
        'A=2',
      ].join('\n'),
    );
    expect(env).toEqual({ A: '2', B: 'two words', C: 'x # y', D: 'plain' });
  });
});

describe('the record of an instance', () => {
  test('reads back what was written, paths with spaces included', () => {
    const record = { name: 'review', checkout: 'C:\\work\\my funny', ports };
    expect(parseInstanceRecord(formatInstanceRecord(record))).toEqual(record);
  });

  test('an incomplete record is no record: new ports are chosen', () => {
    expect(parseInstanceRecord('NAME=x\nCHECKOUT=/a\nSERVER_PORT=5010')).toBeNull();
    expect(parseInstanceRecord('')).toBeNull();
  });
});

describe('the command line', () => {
  test('takes a name in either form and --print', () => {
    expect(parseCliArgs(['--name', 'a', '--print'])).toEqual({ name: 'a', print: true });
    expect(parseCliArgs(['--name=b'])).toEqual({ name: 'b', print: false });
    expect(parseCliArgs([])).toEqual({ print: false });
  });

  test('takes a public URL in either form', () => {
    const expected = { publicUrl: 'https://a.example.com', print: false };
    expect(parseCliArgs(['--public-url', 'https://a.example.com/'])).toEqual(expected);
    expect(parseCliArgs(['--public-url=https://a.example.com'])).toEqual(expected);
    expect(() => parseCliArgs(['--public-url'])).toThrow('--public-url');
  });

  test('refuses an unknown argument or a name without value', () => {
    expect(() => parseCliArgs(['--port', '1'])).toThrow('--port');
    expect(() => parseCliArgs(['--name'])).toThrow('--name');
  });
});

describe('starting a recorded instance', () => {
  const record = { name: 'a', checkout: '/work/a', ports };

  test('from another checkout is refused', () => {
    expect(ownershipProblem('a', '/work/b', record)).toContain('/work/a');
    expect(ownershipProblem('a', '/work/a', record)).toBeNull();
    expect(ownershipProblem('a', '/work/b', null)).toBeNull();
  });

  test('on a port of the main funny, or while running, is refused', () => {
    expect(portsProblem(ports, reservedPorts({ RUNNER_PORT: '3010' }), [])).toContain('runner');
    expect(portsProblem(ports, reservedPorts({}), ['server'])).toContain('server 5010');
    expect(portsProblem(ports, reservedPorts({}), [])).toBeNull();
  });
});

describe('what the launcher prints', () => {
  const info = { name: 'a', url: 'http://localhost:5180', ports, dataDir: '/d' };

  test('says how to log in only for a new database', () => {
    const fresh = startupLines({ ...info, newDatabase: true, env: { ADMIN_PASSWORD: 'x' } });
    expect(fresh).toHaveLength(4);
    expect(fresh[3]).toContain('/d/admin-password.txt');
    expect(fresh[3]).toContain('ADMIN_PASSWORD');
    expect(startupLines({ ...info, newDatabase: false, env: {} })).toHaveLength(3);
  });

  test('names the public URL and the address its proxy forwards to', () => {
    const publicUrl = 'https://dev.example.com';
    const lines = startupLines({ ...info, publicUrl, newDatabase: false, env: {} });
    expect(lines[0]).toBe('a: https://dev.example.com');
    expect(lines[1]).toContain('http://localhost:5180');
  });
});
