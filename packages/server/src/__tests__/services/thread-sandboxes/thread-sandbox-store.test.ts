import { beforeEach, describe, expect, test } from 'bun:test';

import { expectOk } from '@funny/sandbox/testing';

import { resolvePublicServerUrl } from '../../../services/thread-sandboxes/public-server-url.js';
import {
  sqlThreadSandboxStore,
  type ThreadSandboxRow,
} from '../../../services/thread-sandboxes/thread-sandbox-store.js';
import { createTestDb, seedProject, seedThread, seedUser } from '../../helpers/test-db.js';

describe('resolvePublicServerUrl', () => {
  test('prefers FUNNY_PUBLIC_URL, then the Railway public domain', () => {
    expect(
      expectOk(resolvePublicServerUrl({ FUNNY_PUBLIC_URL: 'https://funny.example/app' })),
    ).toBe('https://funny.example');
    expect(expectOk(resolvePublicServerUrl({ RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }))).toBe(
      'https://x.up.railway.app',
    );
  });

  test('refuses missing, invalid, loopback and private addresses', () => {
    for (const env of [
      {},
      { FUNNY_PUBLIC_URL: 'not a url' },
      { FUNNY_PUBLIC_URL: 'http://localhost:3001' },
      { FUNNY_PUBLIC_URL: 'http://192.168.1.10' },
      { FUNNY_PUBLIC_URL: 'http://127.0.0.1:3001' },
      { FUNNY_PUBLIC_URL: 'http://10.0.0.5' },
      { FUNNY_PUBLIC_URL: 'http://10.1' },
      { FUNNY_PUBLIC_URL: 'http://172.16.0.1' },
      { FUNNY_PUBLIC_URL: 'http://funny-server.railway.internal' },
    ]) {
      expect(resolvePublicServerUrl(env).isErr()).toBe(true);
    }
  });

  test('accepts a public name that starts like a private address', () => {
    for (const url of ['https://10.aa', 'https://127.example.com', 'https://172.16.example.com']) {
      expect(expectOk(resolvePublicServerUrl({ FUNNY_PUBLIC_URL: url }))).toBe(url);
    }
  });
});

describe('sqlThreadSandboxStore', () => {
  let testDb: ReturnType<typeof createTestDb>;
  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
  });

  const row = (overrides: Partial<ThreadSandboxRow> = {}): ThreadSandboxRow => ({
    threadId: 't-1',
    userId: 'alice',
    connectionId: 'conn-1',
    provider: 'boat',
    sandboxId: null,
    runnerId: null,
    sizeId: 'default',
    variant: 'base',
    repoUrl: null,
    llmTokenHash: null,
    runnerLink: null,
    state: 'provisioning',
    error: null,
    generation: 0,
    createdAt: '2026-10-31T00:00:00Z',
    updatedAt: '2026-10-31T00:00:00Z',
    ...overrides,
  });

  test('put, update and get round-trip; put replaces an older generation', async () => {
    expect(expectOk(await sqlThreadSandboxStore.get('t-1'))).toBeNull();
    expectOk(await sqlThreadSandboxStore.put(row({ state: 'connecting' })));
    expectOk(await sqlThreadSandboxStore.transition('t-1', 'READY', { runnerId: 'r-box' }));
    expect(expectOk(await sqlThreadSandboxStore.get('t-1'))).toMatchObject({
      state: 'running',
      runnerId: 'r-box',
    });

    expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL'));
    expect(
      expectOk(await sqlThreadSandboxStore.put(row({ generation: 1, state: 'provisioning' }), 0)),
    ).toBe(true);
    expect(expectOk(await sqlThreadSandboxStore.get('t-1'))).toMatchObject({
      generation: 1,
      state: 'provisioning',
      runnerId: null,
    });
  });

  test('put replaces only the inactive generation that was read', async () => {
    const put = async (next: Partial<ThreadSandboxRow>, replaces: number | null) =>
      expectOk(await sqlThreadSandboxStore.put(row({ state: 'queued', ...next }), replaces));
    const stored = async () => expectOk(await sqlThreadSandboxStore.get('t-1'));

    // Two first requests: the second finds the row of the first.
    expect(await put({ sizeId: 'first' }, null)).toBe(true);
    expect(await put({ sizeId: 'second' }, null)).toBe(false);
    // The generation that was read, but active: refused.
    expect(await put({ generation: 1 }, 0)).toBe(false);
    expect(await stored()).toEqual(row({ state: 'queued', sizeId: 'first' }));

    // Two retries that read the same failed row.
    expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL'));
    const retries = await Promise.all([
      put({ generation: 1, sizeId: 'a' }, 0),
      put({ generation: 1, sizeId: 'b' }, 0),
    ]);
    expect(retries.filter(Boolean)).toHaveLength(1);
    expect(await stored()).toMatchObject({ generation: 1, sizeId: retries[0] ? 'a' : 'b' });
    // Failed again since, but no longer the generation that was read.
    expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL'));
    expect(await put({ generation: 1 }, 0)).toBe(false);
  });

  test('a write for another generation changes nothing, and says so', async () => {
    expectOk(await sqlThreadSandboxStore.put(row({ generation: 1, sandboxId: 'new-box' })));
    const before = expectOk(await sqlThreadSandboxStore.get('t-1'));
    expect(expectOk(await sqlThreadSandboxStore.update('t-1', { sandboxId: null }, 0))).toBe(false);
    expect(
      expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL', {}, { generation: 0 })),
    ).toEqual({ applied: false, current: 'provisioning' });
    expect(expectOk(await sqlThreadSandboxStore.get('t-1'))).toEqual(before);

    expect(expectOk(await sqlThreadSandboxStore.update('t-1', { sandboxId: 'x' }, 1))).toBe(true);
    expect(
      expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL', {}, { generation: 1 })),
    ).toEqual({ applied: true, state: 'failed' });
  });

  test('a transition only applies from a state that accepts it — the loser of a race is refused', async () => {
    expectOk(await sqlThreadSandboxStore.put(row({ state: 'running' })));
    // Illegal from `running`: refused, the state is untouched.
    expect(expectOk(await sqlThreadSandboxStore.transition('t-1', 'RESUME'))).toEqual({
      applied: false,
      current: 'running',
    });
    // Two stops race: the first applies, the second finds `stopping` and is refused.
    expect(expectOk(await sqlThreadSandboxStore.transition('t-1', 'STOP'))).toEqual({
      applied: true,
      state: 'stopping',
    });
    expect(expectOk(await sqlThreadSandboxStore.transition('t-1', 'STOP'))).toEqual({
      applied: false,
      current: 'stopping',
    });
    // Gone (thread deleted): refused with no current state.
    expectOk(await sqlThreadSandboxStore.remove('t-1'));
    expect(expectOk(await sqlThreadSandboxStore.transition('t-1', 'FAIL'))).toEqual({
      applied: false,
      current: null,
    });
  });

  test('remove drops the row; removing a missing row is fine', async () => {
    expectOk(await sqlThreadSandboxStore.put(row()));
    expectOk(await sqlThreadSandboxStore.remove('t-1'));
    expect(expectOk(await sqlThreadSandboxStore.get('t-1'))).toBeNull();
    expectOk(await sqlThreadSandboxStore.remove('t-1'));
  });

  test('an LLM proxy token resolves only while its sandbox can run agents', async () => {
    const { mintLlmProxyToken, resolveLlmProxyToken } =
      await import('../../../services/llm-proxy/llm-proxy-tokens.js');
    const llm = mintLlmProxyToken();
    seedUser(testDb.db, 'alice');
    expectOk(await sqlThreadSandboxStore.put(row({ state: 'running', llmTokenHash: llm.hash })));
    expect(expectOk(await resolveLlmProxyToken(llm.token))).toEqual({
      userId: 'alice',
      threadId: 't-1',
    });
    expect(expectOk(await resolveLlmProxyToken('llmp_unknown'))).toBeNull();
    expect(expectOk(await resolveLlmProxyToken('not-a-proxy-token'))).toBeNull();

    expectOk(await sqlThreadSandboxStore.transition('t-1', 'STOP'));
    expectOk(await sqlThreadSandboxStore.transition('t-1', 'STOPPED'));
    expect(expectOk(await resolveLlmProxyToken(llm.token))).toBeNull();

    expectOk(await sqlThreadSandboxStore.transition('t-1', 'RESUME'));
    expectOk(await sqlThreadSandboxStore.transition('t-1', 'READY'));
    expectOk(await sqlThreadSandboxStore.remove('t-1'));
    expect(expectOk(await resolveLlmProxyToken(llm.token))).toBeNull();
  });

  test('the token of a banned or removed account is refused while its sandbox runs', async () => {
    const { mintLlmProxyToken, resolveLlmProxyToken } =
      await import('../../../services/llm-proxy/llm-proxy-tokens.js');
    const llm = mintLlmProxyToken();
    seedUser(testDb.db, 'alice');
    expectOk(await sqlThreadSandboxStore.put(row({ state: 'running', llmTokenHash: llm.hash })));
    expect(expectOk(await resolveLlmProxyToken(llm.token))).not.toBeNull();

    testDb.sqlite.run(`UPDATE "user" SET banned = 1 WHERE id = 'alice'`);
    expect(expectOk(await resolveLlmProxyToken(llm.token))).toBeNull();
    testDb.sqlite.run(`DELETE FROM "user" WHERE id = 'alice'`);
    expect(expectOk(await resolveLlmProxyToken(llm.token))).toBeNull();
  });
});

describe('an idle stop claims only a sandbox that is still idle', () => {
  const IDLE_SINCE = '2026-10-31T00:10:00.000Z';
  let testDb: ReturnType<typeof createTestDb>;

  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  });

  const running = async (thread: { status: string; updatedAt: string }) => {
    seedThread(testDb.db, { id: 't-1', projectId: 'p1', userId: 'alice', ...thread });
    expectOk(
      await sqlThreadSandboxStore.put({
        threadId: 't-1',
        userId: 'alice',
        connectionId: 'conn-1',
        provider: 'boat',
        sandboxId: 'box-1',
        runnerId: 'r-box',
        sizeId: 'default',
        variant: 'base',
        repoUrl: null,
        llmTokenHash: null,
        runnerLink: null,
        state: 'running',
        error: null,
        generation: 0,
        createdAt: '2026-10-31T00:00:00.000Z',
        updatedAt: '2026-10-31T00:00:00.000Z',
      }),
    );
  };
  const stop = () => sqlThreadSandboxStore.transition('t-1', 'STOP', {}, { idleSince: IDLE_SINCE });

  test('an idle thread: the stop applies', async () => {
    await running({ status: 'completed', updatedAt: '2026-10-31T00:00:00.000Z' });
    expect(expectOk(await stop())).toMatchObject({ applied: true, state: 'stopping' });
  });

  test('a thread whose agent started since the sweep listed it: refused', async () => {
    await running({ status: 'running', updatedAt: '2026-10-31T00:00:00.000Z' });
    expect(expectOk(await stop())).toMatchObject({ applied: false, current: 'running' });
  });

  test('a thread that changed after the idle window began: refused', async () => {
    await running({ status: 'completed', updatedAt: '2026-10-31T00:11:00.000Z' });
    expect(expectOk(await stop())).toMatchObject({ applied: false, current: 'running' });
  });
});
