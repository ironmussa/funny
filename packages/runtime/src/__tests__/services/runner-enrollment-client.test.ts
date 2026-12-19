import { describe, expect, test, vi } from 'bun:test';

import { deriveRunnerForwardingKey } from '@funny/shared/auth/runner-keys';
import { mocked } from '@funny/test-kit';

import type { RunnerCredentials } from '../../services/runner-credentials.js';
import {
  REJECTION_GRACE_MS,
  RunnerEnrollmentClient,
  type RunnerEnrollmentClientDependencies,
} from '../../services/runner-enrollment-client.js';

const advertisement = async () => ({
  name: 'test-runner',
  hostname: 'test-host',
  os: 'linux',
  providers: [],
  activeBuiltins: [],
  availableProviders: [],
});

function dependencies(
  fetchImpl: RunnerEnrollmentClientDependencies['fetch'],
): RunnerEnrollmentClientDependencies & {
  saved: RunnerCredentials[];
} {
  const saved: RunnerCredentials[] = [];
  return {
    saved,
    fetch: fetchImpl,
    enroll: vi.fn(async () => ({
      runnerId: 'runner-enrolled',
      token: 'token-enrolled',
      forwardingKey: 'enrolled-key',
      ownerUserId: 'owner-1',
    })),
    loadCredentials: vi.fn(() => null),
    saveCredentials: (value) => saved.push(value),
    clearCredentials: vi.fn(),
    sleep: vi.fn(async () => {}),
    env: { RUNNER_AUTH_SECRET: 'shared-secret' },
  };
}

describe('RunnerEnrollmentClient', () => {
  test('registers, verifies heartbeat, and persists the bearer session', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/register')
        ? Response.json({ runnerId: 'runner-1', token: 'token-1' })
        : Response.json({ ok: true }),
    );
    const deps = dependencies(fetch);
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toEqual({
      runnerId: 'runner-1',
      token: 'token-1',
      // Operator-provisioned: derived locally from the root secret.
      forwardingKey: deriveRunnerForwardingKey('shared-secret', 'runner-1'),
      ownerUserId: null,
    });
    expect(deps.saved).toContainEqual({
      serverUrl: 'http://server.test',
      runnerId: 'runner-1',
      token: 'token-1',
    });
  });

  test('uses the server-delivered key + owner from the registration response', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/register')
        ? Response.json({
            runnerId: 'runner-1',
            token: 'token-1',
            forwardingKey: 'server-derived-key',
            ownerUserId: 'owner-1',
          })
        : Response.json({ ok: true }),
    );
    const deps = dependencies(fetch);
    deps.env = { RUNNER_INVITE_TOKEN: 'invite' };
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    expect(session.forwardingKey).toBe('server-derived-key');
    expect(session.ownerUserId).toBe('owner-1');
    expect(deps.saved).toContainEqual(
      expect.objectContaining({ forwardingKey: 'server-derived-key', ownerUserId: 'owner-1' }),
    );
    // Security M8: nothing secret is written into the env children inherit.
    expect(deps.env).toEqual({ RUNNER_INVITE_TOKEN: 'invite' });
  });

  test('a sandbox runner registers with its provisioning token, without device-link', async () => {
    const sentHeaders: Array<HeadersInit | undefined> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/register')) {
        sentHeaders.push(init?.headers);
        return Response.json({ runnerId: 'runner-box', token: 'token-box', ownerUserId: 'alice' });
      }
      return Response.json({ ok: true });
    });
    const deps = dependencies(fetch);
    deps.env = { RUNNER_PROVISION_TOKEN: 'rprov_abc', RUNNER_INVITE_TOKEN: 'invite' };
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    expect(session.runnerId).toBe('runner-box');
    expect(sentHeaders[0]).toMatchObject({ 'X-Runner-Provision-Token': 'rprov_abc' });
    expect(sentHeaders[0]).not.toHaveProperty('X-Runner-Invite-Token');
    expect(deps.enroll).not.toHaveBeenCalled();
    expect(deps.saved).toContainEqual(expect.objectContaining({ runnerId: 'runner-box' }));
  });

  test('migrates legacy stored root secret to a per-runner key and drops it from disk', async () => {
    const deps = dependencies(async () => Response.json({ ok: true }));
    deps.env = {};
    deps.loadCredentials = vi.fn(() => ({
      serverUrl: 'http://server.test',
      runnerId: 'runner-legacy',
      token: 'token-legacy',
      forwardedSecret: 'old-root-secret',
    }));
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    const expected = deriveRunnerForwardingKey('old-root-secret', 'runner-legacy');
    expect(session.forwardingKey).toBe(expected);
    expect(session.ownerUserId).toBeNull();
    expect(deps.saved).toHaveLength(1);
    expect(deps.saved[0]).toEqual({
      serverUrl: 'http://server.test',
      runnerId: 'runner-legacy',
      token: 'token-legacy',
      forwardingKey: expected,
    });
    expect(JSON.stringify(deps.saved)).not.toContain('old-root-secret');
    expect(deps.env).toEqual({});
  });

  test('falls back to device-link enrollment after rejected credentials', async () => {
    let persisted: RunnerCredentials | null = null;
    const deps = dependencies(async (input) => {
      if (String(input).endsWith('/register')) return new Response('unauthorized', { status: 401 });
      return Response.json({ ok: true });
    });
    deps.loadCredentials = vi.fn(() => persisted);
    deps.saveCredentials = (value) => {
      persisted = value;
      deps.saved.push(value);
    };
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toEqual({
      runnerId: 'runner-enrolled',
      token: 'token-enrolled',
      // The delivered key wins over one derived from the (rejected) env secret.
      forwardingKey: 'enrolled-key',
      ownerUserId: 'owner-1',
    });
    expect(deps.clearCredentials).toHaveBeenCalledTimes(1);
    expect(deps.sleep).not.toHaveBeenCalled();
    // Security M8: the delivered key is never written into process.env.
    expect(deps.env.RUNNER_AUTH_SECRET).toBe('shared-secret');
  });

  // Production: a runner deployed at the same second as the server got one 401
  // from its heartbeat, dropped its credentials and waited for a hand-approved
  // device link. A server still starting may answer 401 for a moment.
  test('a stored credential rejected for a moment is kept, and the session resumes', async () => {
    let heartbeats = 0;
    const deps = dependencies(async (input) => {
      if (String(input).endsWith('/register')) return new Response('unauthorized', { status: 401 });
      heartbeats += 1;
      return heartbeats <= 2
        ? new Response('restarting', { status: 401 })
        : Response.json({ ok: true });
    });
    deps.env = {};
    deps.loadCredentials = vi.fn(() => ({
      serverUrl: 'http://server.test',
      runnerId: 'runner-1',
      token: 'token-1',
      forwardingKey: 'key-1',
    }));
    let clock = 0;
    deps.now = () => clock;
    deps.sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toMatchObject({
      runnerId: 'runner-1',
      token: 'token-1',
    });
    expect(deps.clearCredentials).not.toHaveBeenCalled();
    expect(deps.enroll).not.toHaveBeenCalled();
  });

  test('a stored credential the server keeps rejecting is dropped for a device link', async () => {
    let stored: RunnerCredentials | null = {
      serverUrl: 'http://server.test',
      runnerId: 'runner-deleted',
      token: 'token-deleted',
      forwardingKey: 'key-1',
    };
    const deps = dependencies(async (input) => {
      if (String(input).endsWith('/register')) return new Response('unauthorized', { status: 401 });
      // The heartbeat answers for the enrolled runner only.
      return stored?.runnerId === 'runner-enrolled'
        ? Response.json({ ok: true })
        : new Response('unauthorized', { status: 401 });
    });
    deps.env = {};
    deps.loadCredentials = vi.fn(() => stored);
    deps.saveCredentials = (value) => {
      stored = value;
      deps.saved.push(value);
    };
    deps.clearCredentials = vi.fn(() => {
      stored = null;
    });
    let clock = 0;
    deps.now = () => clock;
    deps.sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toMatchObject({ runnerId: 'runner-enrolled' });
    // Dropped once the grace ran out (and again, harmlessly, before the device link).
    expect(deps.clearCredentials).toHaveBeenCalled();
    expect(deps.enroll).toHaveBeenCalledTimes(1);
    // It kept trying for the whole grace before giving the credential up.
    expect(clock).toBeGreaterThanOrEqual(REJECTION_GRACE_MS);
  });

  test('keeps a successful registration when heartbeat verification is temporarily unavailable', async () => {
    const deps = dependencies(async (input) => {
      if (String(input).endsWith('/register')) {
        return Response.json({ runnerId: 'runner-1', token: 'token-1' });
      }
      throw new Error('server restarting');
    });
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toMatchObject({
      runnerId: 'runner-1',
      token: 'token-1',
    });
  });

  test('retries failed registration with linear backoff capped at 15s', async () => {
    let registerCalls = 0;
    const deps = dependencies(async (input) => {
      if (String(input).endsWith('/register')) {
        registerCalls++;
        return registerCalls < 4
          ? new Response('unavailable', { status: 503 })
          : Response.json({ runnerId: 'runner-1', token: 'token-1' });
      }
      return Response.json({ ok: true });
    });
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    await expect(client.bootstrap()).resolves.toMatchObject({
      runnerId: 'runner-1',
      token: 'token-1',
    });
    expect(registerCalls).toBe(4);
    expect(mocked(deps.sleep).mock.calls.map(([ms]) => ms)).toEqual([2000, 4000, 6000]);
  });

  test('a stored key from another root secret is replaced by registering again', async () => {
    // The heartbeat accepts the bearer token whatever the key, so resuming
    // would keep a key the server no longer signs with.
    const fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/register')
        ? Response.json({ runnerId: 'runner-1', token: 'token-2' })
        : Response.json({ ok: true }),
    );
    const deps = dependencies(fetch);
    deps.loadCredentials = vi.fn(() => ({
      serverUrl: 'http://server.test',
      runnerId: 'runner-1',
      token: 'token-1',
      forwardingKey: deriveRunnerForwardingKey('previous-secret', 'runner-1'),
    }));
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    expect(session.forwardingKey).toBe(deriveRunnerForwardingKey('shared-secret', 'runner-1'));
    expect(session.token).toBe('token-2');
  });

  test('a stored key from the current root secret resumes without registering', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ ok: true }));
    const deps = dependencies(fetch);
    deps.loadCredentials = vi.fn(() => ({
      serverUrl: 'http://server.test',
      runnerId: 'runner-1',
      token: 'token-1',
      forwardingKey: deriveRunnerForwardingKey('shared-secret', 'runner-1'),
    }));
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    expect(session.token).toBe('token-1');
    expect(fetch.mock.calls.some(([input]) => String(input).endsWith('/register'))).toBe(false);
  });

  test('advertises the current provider state on request, once it has a session', async () => {
    let available = ['codex'];
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).endsWith('/register')
        ? Response.json({ runnerId: 'runner-1', token: 'token-1' })
        : Response.json({ ok: true }),
    );
    const client = new RunnerEnrollmentClient(
      'http://server.test',
      async () => ({ ...(await advertisement()), availableProviders: available }),
      dependencies(fetch),
    );
    // No session yet: nothing to tell, and nothing is sent.
    expect(await client.advertise()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    await client.bootstrap();
    available = ['codex', 'claude'];
    expect(await client.advertise()).toBe(true);
    const [url, init] = fetch.mock.calls.at(-1)!;
    expect(String(url)).toBe('http://server.test/api/runners/heartbeat');
    expect(JSON.parse(String(init?.body)).availableProviders).toEqual(['codex', 'claude']);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token-1');
  });

  test('a refused or failed advertisement answers false instead of throwing', async () => {
    let heartbeat: () => Promise<Response> = async () => Response.json({ ok: true });
    const fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/register')
        ? Response.json({ runnerId: 'runner-1', token: 'token-1' })
        : heartbeat(),
    );
    const client = new RunnerEnrollmentClient(
      'http://server.test',
      advertisement,
      dependencies(fetch),
    );
    await client.bootstrap();
    heartbeat = async () => new Response('gone', { status: 404 });
    expect(await client.advertise()).toBe(false);
    heartbeat = async () => {
      throw new Error('network down');
    };
    expect(await client.advertise()).toBe(false);
  });

  test('an enrolled runner with a stale root secret keeps its stored key', async () => {
    let stored: RunnerCredentials | null = {
      serverUrl: 'http://server.test',
      runnerId: 'runner-1',
      token: 'token-1',
      forwardingKey: 'server-delivered-key',
    };
    const fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/register')
        ? new Response('bad secret', { status: 401 })
        : Response.json({ ok: true }),
    );
    const deps = dependencies(fetch);
    deps.loadCredentials = vi.fn(() => stored);
    deps.saveCredentials = (value) => {
      stored = value;
    };
    deps.clearCredentials = vi.fn(() => {
      stored = null;
    });
    const client = new RunnerEnrollmentClient('http://server.test', advertisement, deps);

    const session = await client.bootstrap();
    // Registration with the stale secret is refused; no new device link.
    expect(session.forwardingKey).toBe('server-delivered-key');
    expect(deps.enroll).not.toHaveBeenCalled();
    expect(deps.clearCredentials).not.toHaveBeenCalled();
  });
});
