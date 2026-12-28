/**
 * The store of users' GitHub connections (openspec github-app-one-click-connect,
 * tasks 3.1 and 3.3): every row of its transition table, on the migrated
 * database, and the renewal shared by several processes.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { sql } from 'drizzle-orm';
import { errAsync, okAsync } from 'neverthrow';

import * as auditModule from '../../../lib/audit.js';
import type { ConnectionStore, UserTokens } from '../../../services/github-app/connections.js';
import { useTemporaryKeyring, useTestDb } from './helpers.js';

useTemporaryKeyring();
const { CONNECTION_TRANSITIONS, createConnectionStore, LEASE_MS } =
  await import('../../../services/github-app/connections.js');
const { createUserConnections } = await import('../../../services/github-app/user-connection.js');

const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-23T10:00:00Z');
const APP = {
  appId: '42',
  privateKey: 'unused',
  slug: 'funny-acme',
  owner: 'acme',
  clientId: 'Iv1.acme',
  clientSecret: 'secret',
  source: 'database' as const,
};

let clock = START;
let testDb: Awaited<ReturnType<typeof useTestDb>>;
let store: ConnectionStore;

beforeEach(async () => {
  clock = START;
  testDb = await useTestDb();
  store = createConnectionStore(() => clock);
});

const tokens = (n: number, extra: Partial<UserTokens> = {}): UserTokens => ({
  accessToken: `ghu_${n}`,
  accessExpiresAt: new Date(clock + 8 * HOUR).toISOString(),
  refreshToken: `ghr_${n}`,
  refreshExpiresAt: new Date(clock + 180 * 24 * HOUR).toISOString(),
  ...extra,
});
const connect = (userId = 'alice', n = 1, extra: Partial<UserTokens> = {}) =>
  store.connect(userId, '42', { githubUserId: `gh-${userId}`, login: userId }, tokens(n, extra));
const stateOf = async (userId = 'alice') => (await store.get(userId))?.state ?? null;

describe('the connection store', () => {
  test('tokens are encrypted at rest', async () => {
    await connect();
    const row = JSON.stringify(testDb.db.all(sql`SELECT * FROM github_connections`));
    expect(row).toContain('"login":"alice"');
    expect(row).not.toContain('ghu_1');
    expect(row).not.toContain('ghr_1');
  });

  test('each transition moves only from its legal states, and an ended connection keeps no token', async () => {
    const run = {
      renew: async () => {
        testDb.db.run(sql`UPDATE github_connections SET lease_id = 'l1'`);
        return store.renewed('alice', 'l1', tokens(2));
      },
      renewalRefused: async () => {
        testDb.db.run(sql`UPDATE github_connections SET lease_id = 'l1'`);
        return store.renewalRefused('alice', 'l1');
      },
      tokenRefused: async () => (await store.tokenRefused('ghu_1')).length > 0,
      revokedOnGithub: async () => (await store.revokedOnGithub('42', 'gh-alice')).length > 0,
    };
    for (const name of ['renew', 'renewalRefused', 'tokenRefused', 'revokedOnGithub'] as const) {
      const { from, to } = CONNECTION_TRANSITIONS[name];
      for (const state of ['active', 'expired', 'revoked'] as const) {
        await connect();
        testDb.db.run(sql`UPDATE github_connections SET state = ${state}`);
        const legal = from.some((s) => s === state);
        expect([name, state, await run[name]()]).toEqual([name, state, legal]);
        expect([name, state, await stateOf()]).toEqual([name, state, legal ? to : state]);
        if (legal && to !== 'active') {
          expect(await store.get('alice')).toMatchObject({
            login: 'alice',
            accessTokenEnc: null,
            accessTokenHash: null,
            refreshTokenEnc: null,
          });
        }
      }
    }
  });

  test('connecting again takes the place of an ended connection', async () => {
    await connect();
    await store.tokenRefused('ghu_1');
    await connect('alice', 2);
    expect(await stateOf()).toBe('active');
  });

  test('a refusal of an old token does not end the connection renewed since', async () => {
    await connect();
    await connect('alice', 2);
    expect(await store.tokenRefused('ghu_1')).toEqual([]);
    expect(await stateOf()).toBe('active');
  });

  test('ending one user, or the App, leaves the rest alone', async () => {
    await connect('alice');
    await connect('bob', 2);
    await store.installRequested('alice', 'acme/app');
    expect(await store.remove('alice')).toBe(true);
    expect(await store.remove('alice')).toBe(false);
    expect(await store.installPending('alice', 'acme/app')).toBe(false);
    expect(await stateOf('bob')).toBe('active');

    // The webhook of another App says nothing about this one.
    expect(await store.revokedOnGithub('99', 'gh-bob')).toEqual([]);
    // The App connected again keeps its users; another App in its place does not.
    await store.removeOtherApps('42');
    expect(await stateOf('bob')).toBe('active');
    await store.removeOtherApps('43');
    expect(await stateOf('bob')).toBeNull();

    await connect('alice');
    await store.removeOtherApps(null);
    expect(await stateOf('alice')).toBeNull();
  });
});

/** One server process: its own service over the shared database. */
function serverProcess(
  refresh: Parameters<typeof createUserConnections>[0]['authorization']['refresh'],
) {
  return createUserConnections({
    store,
    authorization: { refresh },
    app: async () => APP,
    now: () => clock,
    wait: async () => Bun.sleep(1),
  });
}

describe('renewing a connection', () => {
  test('a token with time left is used as it is', async () => {
    await connect();
    const service = serverProcess(() =>
      errAsync({ kind: 'refused', message: 'must not be asked' }),
    );
    expect(await service.accessToken('alice')).toBe('ghu_1');
    expect(await service.accessToken('nobody')).toBeNull();
  });

  test('two processes renew once and both use the result', async () => {
    await connect();
    clock += 8 * HOUR;
    const asked: string[] = [];
    const refresh = (_app: unknown, refreshToken: string) => {
      asked.push(refreshToken);
      return okAsync(undefined)
        .andThen(() => okAsync(Bun.sleep(20)))
        .map(() => tokens(2));
    };
    const [a, b] = [serverProcess(refresh), serverProcess(refresh)];
    expect(await Promise.all([a.accessToken('alice'), b.accessToken('alice')])).toEqual([
      'ghu_2',
      'ghu_2',
    ]);
    expect(asked).toEqual(['ghr_1']);
    expect(await store.get('alice')).toMatchObject({ state: 'active', leaseId: null });
  });

  test('a refused renewal ends the connection', async () => {
    await connect();
    clock += 8 * HOUR;
    const service = serverProcess(() =>
      errAsync({ kind: 'refused', message: 'bad_refresh_token' }),
    );
    expect(await service.accessToken('alice')).toBeNull();
    expect(await stateOf()).toBe('expired');
  });

  test('GitHub unreachable keeps the connection, and the next use tries again', async () => {
    await connect();
    clock += 8 * HOUR;
    let down = true;
    const service = serverProcess(() =>
      down ? errAsync({ kind: 'unavailable', message: '502' }) : okAsync(tokens(2)),
    );
    expect(await service.accessToken('alice')).toBeNull();
    expect(await stateOf()).toBe('active');
    down = false;
    expect(await service.accessToken('alice')).toBe('ghu_2');
  });

  test('while the old token still works, a failed renewal gives it', async () => {
    await connect();
    clock += 8 * HOUR - 60_000;
    const service = serverProcess(() => errAsync({ kind: 'unavailable', message: '502' }));
    expect(await service.accessToken('alice')).toBe('ghu_1');
  });

  test('a lease left by a process that died lapses', async () => {
    await connect();
    clock += 8 * HOUR;
    const hash = (await store.get('alice'))?.accessTokenHash ?? '';
    expect(await store.takeLease('alice', hash, 'dead')).toBe(true);
    expect(await store.takeLease('alice', hash, 'other')).toBe(false);
    clock += LEASE_MS + 1;
    const service = serverProcess(() => okAsync(tokens(2)));
    expect(await service.accessToken('alice')).toBe('ghu_2');
    // The dead process comes back: its lease is gone, and so is its result.
    expect(await store.renewed('alice', 'dead', tokens(3))).toBe(false);
  });

  test('nothing is asked for more than five minutes before the token expires', async () => {
    await connect();
    let asked = 0;
    const service = serverProcess(() => {
      asked++;
      return okAsync(tokens(2));
    });
    clock += 8 * HOUR - 5 * 60_000 - 1;
    expect(await service.accessToken('alice')).toBe('ghu_1');
    expect(asked).toBe(0);
    clock += 1;
    expect(await service.accessToken('alice')).toBe('ghu_2');
    expect(asked).toBe(1);
  });

  test('an expired token that nothing can renew ends the connection', async () => {
    await connect('alice', 1, { refreshToken: null, refreshExpiresAt: null });
    clock += 8 * HOUR;
    const service = serverProcess(() => okAsync(tokens(2)));
    expect(await service.accessToken('alice')).toBeNull();
    expect(await stateOf()).toBe('expired');
  });

  test('who waited for a renewal that failed does not ask GitHub again', async () => {
    await connect();
    clock += 8 * HOUR;
    let asked = 0;
    const refresh = () => {
      asked++;
      return okAsync(undefined)
        .andThen(() => okAsync(Bun.sleep(20)))
        .andThen(() => errAsync({ kind: 'unavailable' as const, message: '502' }));
    };
    const [a, b] = [serverProcess(refresh), serverProcess(refresh)];
    expect(await Promise.all([a.accessToken('alice'), b.accessToken('alice')])).toEqual([
      null,
      null,
    ]);
    expect(asked).toBe(1);
    expect(await stateOf()).toBe('active');
  });

  test('without an App there is no token', async () => {
    await connect();
    const service = createUserConnections({
      store,
      authorization: { refresh: () => okAsync(tokens(2)) },
      app: async () => null,
    });
    expect(await service.accessToken('alice')).toBeNull();
  });

  test('every way a connection ends leaves an audit record that names its user', async () => {
    const audits = spyOn(auditModule, 'audit').mockImplementation(() => {});
    try {
      const service = serverProcess(() => errAsync({ kind: 'refused', message: 'bad token' }));
      await connect('alice', 1);
      await connect('bob', 2);
      await connect('carol', 3);
      await service.tokenRefused('ghu_1');
      await service.revokedOnGithub('42', 'gh-bob');
      clock += 8 * HOUR;
      await service.accessToken('carol');
      expect(audits.mock.calls.map(([entry]) => [entry.action, entry.meta?.userId])).toEqual([
        ['github.connection_ended', 'alice'],
        ['github.connection_ended', 'bob'],
        ['github.connection_ended', 'carol'],
      ]);
    } finally {
      audits.mockRestore();
    }
  });

  // Open bug (formal/connections/refused-old-token.tla.ts): GitHub ends the old token when it
  // grants the new one, so a 401 for the old one says nothing while a renewal is under way.
  test.failing('a 401 for the old token during a renewal does not end the connection', async () => {
    await connect();
    clock += 8 * HOUR - 60_000;
    const service = serverProcess(() =>
      okAsync(undefined)
        .andThen(() => okAsync(other.tokenRefused('ghu_1')))
        .map(() => tokens(2)),
    );
    const other = serverProcess(() => errAsync({ kind: 'refused', message: 'must not be asked' }));
    expect(await service.accessToken('alice')).toBe('ghu_2');
    expect(await stateOf()).toBe('active');
    expect(await other.accessToken('alice')).toBe('ghu_2');
  });

  test('a connection through another App is not used', async () => {
    await store.connect('alice', '7', { githubUserId: '1', login: 'alice' }, tokens(1));
    const service = serverProcess(() => okAsync(tokens(2)));
    expect(await service.accessToken('alice')).toBeNull();
  });

  test('an App whose tokens do not expire is never renewed', async () => {
    await connect('alice', 1, {
      accessExpiresAt: null,
      refreshToken: null,
      refreshExpiresAt: null,
    });
    clock += 1000 * 24 * HOUR;
    const service = serverProcess(() =>
      errAsync({ kind: 'refused', message: 'must not be asked' }),
    );
    expect(await service.accessToken('alice')).toBe('ghu_1');
  });
});
