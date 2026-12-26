/**
 * Sign-ins to MCP servers (openspec mcp-sign-in-for-every-agent): who may use
 * one, one renewal at a time, and a sign-in that ended stays ended. Real
 * migrated database and keyring.
 */
process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { mcpConnections, projects } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import {
  createMcpConnections,
  type McpRenewalResult,
  type McpTokenRequest,
} from '../../services/mcp-connections/service.js';
import {
  COOLDOWN_MS,
  createMcpConnectionStore,
  LEASE_MS,
  mcpTokenHash,
  type McpSignIn,
} from '../../services/mcp-connections/store.js';
import { removeMember } from '../../services/project-manager.js';
import { createTestDb, seedProject, seedProjectMember, seedThread } from '../helpers/test-db.js';

const START = Date.parse('2026-12-26T00:00:00.000Z');
const HOUR = 3_600_000;
let testDb: ReturnType<typeof createTestDb>;
let clock = START;

const store = createMcpConnectionStore(() => clock);
const service = createMcpConnections({ store, now: () => clock });
const at = (ms: number) => new Date(START + ms).toISOString();

const alice = { threadId: 't1', runnerId: 'laptop', runnerOwnerId: 'alice' };
const signIn = (changes: Partial<McpSignIn> = {}): McpSignIn => ({
  projectId: 'p1',
  serverName: 'linear',
  serverUrl: 'https://mcp.example.com/mcp',
  resource: 'https://mcp.example.com/mcp',
  tokenEndpoint: 'https://auth.example.com/token',
  clientId: 'client',
  clientSecret: 'client-secret',
  scope: 'read',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  expiresAt: at(HOUR),
  ...changes,
});
const connect = async (changes: Partial<McpSignIn> = {}) =>
  (await service.signedIn(alice, signIn(changes)))._unsafeUnwrap();
const ask = async (connectionId: string, more: Partial<McpTokenRequest> = {}) =>
  (await service.tokenFor({ ...alice, connectionId, renewed: false, ...more }))._unsafeUnwrap();
const settle = async (connectionId: string, leaseId: string, more: Partial<McpRenewalResult>) =>
  (
    await service.settleRenewal({
      ...alice,
      connectionId,
      leaseId,
      outcome: 'renewed',
      ...more,
    })
  )._unsafeUnwrap();
/** Ask when a renewal is due, and take its lease. */
const lease = async (id: string, more: Partial<McpTokenRequest> = {}) => {
  const answer = await ask(id, more);
  if (answer.status !== 'renew') throw new Error(`expected a lease, got ${answer.status}`);
  return answer;
};
const rows = () => testDb.db.select().from(mcpConnections).all();

beforeEach(async () => {
  clock = START;
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  seedProject(testDb.db, { id: 'p2', userId: 'alice' });
  seedProjectMember(testDb.db, { projectId: 'p1', userId: 'bob', role: 'member' });
  seedProjectMember(testDb.db, { projectId: 'p1', userId: 'dave', role: 'viewer' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
  seedThread(testDb.db, { id: 't2', projectId: 'p2', userId: 'alice' });
  seedThread(testDb.db, { id: 'bobs', projectId: 'p1', userId: 'bob' });
  seedThread(testDb.db, { id: 'daves', projectId: 'p1', userId: 'dave' });
  seedThread(testDb.db, { id: 'reviewer', projectId: 'p1', userId: 'alice', readOnly: 1 });
});

describe('storing a sign-in', () => {
  test('no secret is in clear in the row, the answer or the audit log', async () => {
    const info = spyOn(log, 'info');
    const id = await connect();
    const listed = (await service.listForThread(alice))._unsafeUnwrap();
    expect(listed).toEqual([
      { id, serverName: 'linear', serverUrl: 'https://mcp.example.com/mcp' },
    ]);
    const written = JSON.stringify([rows(), info.mock.calls]);
    info.mockRestore();
    for (const secret of ['access-1', 'refresh-1', 'client-secret']) {
      expect(written).not.toContain(secret);
    }
  });

  test('signing in again keeps the id and takes the place of the earlier sign-in', async () => {
    const first = await connect();
    expect(await connect({ accessToken: 'access-2' })).toBe(first);
    expect(rows()).toHaveLength(1);
    expect(await ask(first)).toMatchObject({ status: 'token', token: 'access-2' });
  });

  test('one to another address is another sign-in: an agent of the first is not moved', async () => {
    const first = await connect();
    const second = await connect({ serverUrl: 'https://new.example.com/mcp' });
    expect(second).not.toBe(first);
    expect(rows().map((row) => row.id)).toEqual([second]);
    expect(await ask(first)).toEqual({ status: 'ended' });
  });

  test.each([
    { serverUrl: 'file:///etc/passwd' },
    { serverUrl: 'http://mcp.example.com/mcp' },
    { tokenEndpoint: 'http://auth.example.com/token' },
    { tokenEndpoint: 'not a url' },
  ])('an address a token cannot safely go to is refused: %o', async (changes) => {
    const saved = await service.signedIn(alice, signIn(changes));
    expect(saved._unsafeUnwrapErr().kind).toBe('invalid');
  });

  test('a viewer and a stranger cannot store one', async () => {
    for (const runnerOwnerId of ['dave', 'mallory']) {
      const saved = await service.signedIn({ runnerId: 'r', runnerOwnerId }, signIn());
      expect(saved._unsafeUnwrapErr().kind).toBe('refused');
    }
    expect(rows()).toEqual([]);
  });

  test('a member removed while it is stored leaves none', async () => {
    const racing = createMcpConnections({
      store: {
        ...store,
        async signedIn(userId, value) {
          await removeMember('p1', userId);
          return store.signedIn(userId, value);
        },
      },
      now: () => clock,
    });
    const saved = await racing.signedIn({ runnerId: 'r', runnerOwnerId: 'bob' }, signIn());
    expect(saved._unsafeUnwrapErr().kind).toBe('refused');
    expect(rows()).toEqual([]);
  });

  test('it goes with the membership and with the project', async () => {
    await service.signedIn({ runnerId: 'r', runnerOwnerId: 'bob' }, signIn());
    await connect();
    await removeMember('p1', 'bob');
    expect(rows().map((row) => row.userId)).toEqual(['alice']);
    testDb.db.delete(projects).run();
    expect(rows()).toEqual([]);
  });
});

describe('who gets a token', () => {
  test.each([
    ["another user's runner", { runnerOwnerId: 'bob' }],
    ['a thread of another project', { threadId: 't2' }],
    ['another member of the project', { threadId: 'bobs', runnerOwnerId: 'bob' }],
    ['an owner who only views the project', { threadId: 'daves', runnerOwnerId: 'dave' }],
    ['a read-only thread', { threadId: 'reviewer' }],
    ['a thread that does not exist', { threadId: 'nope' }],
  ])('%s is refused', async (_name, who) => {
    const connectionId = await connect();
    const asker = { ...alice, ...who };
    const answer = await service.tokenFor({ ...asker, connectionId, renewed: false });
    expect(answer._unsafeUnwrapErr().kind).toBe('refused');
    const settled = await service.settleRenewal({
      ...asker,
      connectionId,
      leaseId: 'l',
      outcome: 'refused',
    });
    expect(settled._unsafeUnwrapErr().kind).toBe('refused');
  });

  test("another member is not offered the first one's sign-in", async () => {
    await connect();
    const listed = await service.listForThread({
      threadId: 'bobs',
      runnerId: 'r',
      runnerOwnerId: 'bob',
    });
    expect(listed._unsafeUnwrap()).toEqual([]);
  });

  test('signing out deletes it, for its owner only', async () => {
    const id = await connect();
    expect((await service.signOut('bob', 'p1', id))._unsafeUnwrap()).toBe(false);
    expect((await service.signOut('alice', 'p2', id))._unsafeUnwrap()).toBe(false);
    expect((await service.signOut('alice', 'p1', id))._unsafeUnwrap()).toBe(true);
    expect(await ask(id)).toEqual({ status: 'ended' });
  });
});

describe('renewing', () => {
  test('a token with time left is answered as it is', async () => {
    expect(await ask(await connect())).toEqual({
      status: 'token',
      serverUrl: 'https://mcp.example.com/mcp',
      token: 'access-1',
    });
  });

  test('of four that ask after the expiry, one renews and the others wait for its token', async () => {
    const id = await connect();
    clock = START + HOUR + 1;
    const answers = await Promise.all([ask(id), ask(id), ask(id), ask(id)]);
    expect(answers.map((a) => a.status).sort()).toEqual(['renew', 'wait', 'wait', 'wait']);
    const winner = answers.find((a) => a.status === 'renew');
    if (winner?.status !== 'renew') throw new Error('nobody renews');
    expect(winner.token).toBeUndefined();
    expect(winner.renewal).toMatchObject({
      refreshToken: 'refresh-1',
      tokenEndpoint: 'https://auth.example.com/token',
      clientId: 'client',
      clientSecret: 'client-secret',
      resource: 'https://mcp.example.com/mcp',
    });
    await settle(id, winner.renewal.leaseId, {
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresAt: at(3 * HOUR),
    });
    expect(await ask(id)).toMatchObject({ status: 'token', token: 'access-2' });
    clock = START + 3 * HOUR;
    expect((await lease(id)).renewal.refreshToken).toBe('refresh-2');
  });

  test('shortly before the expiry, the others go on with the token that still works', async () => {
    const id = await connect();
    clock = START + HOUR - 60_000;
    expect((await lease(id)).token).toBe('access-1');
    expect(await ask(id)).toMatchObject({ status: 'token', token: 'access-1' });
  });

  test('a refresh token stays when the server sends no new one', async () => {
    const id = await connect();
    clock = START + HOUR;
    const { renewal } = await lease(id);
    await settle(id, renewal.leaseId, { accessToken: 'access-2', expiresAt: at(2 * HOUR) });
    clock = START + 2 * HOUR;
    expect((await lease(id)).renewal.refreshToken).toBe('refresh-1');
  });

  test('a lapsed lease can be taken, and its first holder writes nothing', async () => {
    const id = await connect();
    clock = START + HOUR;
    const first = await lease(id);
    clock += LEASE_MS + 1;
    const second = await lease(id);
    expect(await settle(id, first.renewal.leaseId, { accessToken: 'late' })).toBe(false);
    expect(await settle(id, first.renewal.leaseId, { outcome: 'refused' })).toBe(false);
    expect(await settle(id, second.renewal.leaseId, { accessToken: 'access-2' })).toBe(true);
    expect(await ask(id)).toMatchObject({ token: 'access-2' });
  });

  test('a refused renewal ends it: no credential stays, and it stays ended', async () => {
    const id = await connect();
    clock = START + HOUR;
    const { renewal } = await lease(id);
    expect(await settle(id, renewal.leaseId, { outcome: 'refused' })).toBe(true);
    expect(rows()[0]).toMatchObject({
      state: 'ended',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      clientSecretEnc: null,
    });
    expect(await settle(id, renewal.leaseId, { accessToken: 'access-2' })).toBe(false);
    expect(await ask(id)).toEqual({ status: 'ended' });
    expect((await service.listForThread(alice))._unsafeUnwrap()).toEqual([]);
    // Until the member signs in again.
    expect(await connect({ accessToken: 'access-3', expiresAt: at(9 * HOUR) })).toBe(id);
    expect(await ask(id)).toMatchObject({ token: 'access-3' });
  });

  test('an unreachable authorization server is left alone for a moment', async () => {
    const id = await connect();
    clock = START + HOUR - 60_000;
    const early = await lease(id);
    await settle(id, early.renewal.leaseId, { outcome: 'unreachable' });
    expect(await ask(id)).toMatchObject({ status: 'token', token: 'access-1' });
    expect(await ask(id, { refusedTokenHash: mcpTokenHash('access-1') })).toEqual({
      status: 'unreachable',
    });
    clock += COOLDOWN_MS + 1;
    await lease(id);
  });
});

describe('a token the MCP server refuses', () => {
  const refusedTokenHash = mcpTokenHash('access-1');

  test('it is renewed before its time, and one refused late is not', async () => {
    const id = await connect();
    const { renewal, token } = await lease(id, { refusedTokenHash });
    expect(token).toBeUndefined();
    await settle(id, renewal.leaseId, { accessToken: 'access-2', expiresAt: at(HOUR) });
    expect(await ask(id, { refusedTokenHash })).toMatchObject({ token: 'access-2' });
  });

  test('refused right after its renewal, the sign-in ends', async () => {
    const id = await connect();
    expect(await ask(id, { refusedTokenHash, renewed: true })).toEqual({ status: 'ended' });
    expect(rows()[0].state).toBe('ended');
  });

  test('one decided on before a renewal does not end it, also when the token is the same', async () => {
    const id = await connect();
    const before = await store.get(id);
    const { renewal } = await lease(id, { refusedTokenHash });
    await settle(id, renewal.leaseId, {
      accessToken: 'access-1',
      refreshToken: 'refresh-2',
      expiresAt: at(HOUR),
    });
    const late = createMcpConnections({
      store: { ...store, get: async () => before },
      now: () => clock,
    });
    const answer = await late.tokenFor({
      ...alice,
      connectionId: id,
      refusedTokenHash,
      renewed: true,
    });
    expect(answer._unsafeUnwrap()).toEqual({ status: 'wait' });
    expect(rows()[0].state).toBe('active');
  });

  test('without a refresh token it works until it expires or is refused', async () => {
    const id = await connect({ refreshToken: null });
    clock = START + HOUR - 1000;
    expect(await ask(id)).toMatchObject({ status: 'token' });
    clock = START + HOUR;
    expect(await ask(id)).toEqual({ status: 'ended' });
    await connect({ refreshToken: null, expiresAt: null });
    expect(await ask(id, { refusedTokenHash })).toEqual({ status: 'ended' });
  });
});
