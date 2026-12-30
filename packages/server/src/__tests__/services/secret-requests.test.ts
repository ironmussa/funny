/**
 * Secret requests (openspec agent-secret-requests): who may ask and answer,
 * the two deliveries, the state machine's compare-and-set writes, limits,
 * expiry, and that no value reaches a follow-up, a view or an audit entry.
 * Real migrated in-memory SQLite, fake keyring, recorded follow-ups.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import {
  SECRET_FILE_TTL_MS,
  SECRET_REQUEST_MAX_PENDING_PER_THREAD,
  SECRET_REQUEST_MAX_PER_HOUR,
  SECRET_REQUEST_REASON_MAX_LENGTH,
  SECRET_REQUEST_TTL_MS,
} from '@funny/shared/contracts/secret-requests';
import { eq } from 'drizzle-orm';

import { projectSecrets, secretRequests } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { createProjectSecretsService, removeNamedSecret } from '../../services/project-secrets.js';
import { nextSecretRequestState } from '../../services/secret-requests/machine.js';
import {
  createSecretRequestsService,
  fileExpiresAt,
  isExistingFile,
  outcomeFollowUp,
} from '../../services/secret-requests/service.js';
import { createTestDb, seedProject, seedProjectMember, seedThread } from '../helpers/test-db.js';

const VALUE = 'sk_live_super_secret_value';

let testDb: ReturnType<typeof createTestDb>;
let ids = 0;
let now = new Date('2026-12-03T10:00:00.000Z');
let sandboxRunners: Record<string, string> = {};
let followUps: { ownerId: string; threadId: string; content: string }[] = [];

const fakeCrypto = {
  encrypt: (plain: string) => `enc:${[...plain].reverse().join('')}`,
  decrypt: (stored: string) =>
    stored.startsWith('enc:') ? [...stored.slice(4)].reverse().join('') : null,
  isEncryptedWithActiveKey: () => true,
};

function service() {
  const secrets = createProjectSecretsService({
    newId: () => `ps${++ids}`,
    now: () => now,
    crypto: fakeCrypto,
    sandboxThreadOfRunner: async (runnerId) => sandboxRunners[runnerId] ?? null,
  });
  return createSecretRequestsService({
    db: testDb.db,
    newId: () => `req${++ids}`,
    now: () => now,
    crypto: fakeCrypto,
    sandboxThreadOfRunner: async (runnerId) => sandboxRunners[runnerId] ?? null,
    setProjectSecret: (userId, input) => secrets.set(userId, input),
    removeProjectSecret: (userId, target) => removeNamedSecret(secrets, userId, target),
    canManageProject: async (userId) => userId === 'alice',
    postFollowUp: async (ownerId, threadId, content) => {
      followUps.push({ ownerId, threadId, content });
    },
  });
}

/** Lets the fire-and-forget follow-ups settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ask = (
  svc: ReturnType<typeof service>,
  overrides: Partial<Parameters<ReturnType<typeof service>['create']>[0]> = {},
) =>
  svc.create({
    threadId: 't1',
    runnerId: 'runner-alice',
    runnerOwnerId: 'alice',
    name: 'STRIPE_KEY',
    reason: 'Run the billing integration tests',
    delivery: 'secret',
    ...overrides,
  });

beforeEach(async () => {
  testDb = createTestDb();
  ids = 0;
  now = new Date('2026-12-03T10:00:00.000Z');
  sandboxRunners = {};
  followUps = [];
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  seedProjectMember(testDb.db, { projectId: 'p1', userId: 'carol', role: 'member' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
  seedThread(testDb.db, { id: 'scratch', projectId: null, userId: 'alice', isScratch: 1 });
});

describe('the state machine', () => {
  test('allows only its declared transitions', () => {
    expect(nextSecretRequestState('pending', 'answer')).toBe('saved');
    expect(nextSecretRequestState('saved', 'deliver')).toBe('delivered');
    expect(nextSecretRequestState('pending', 'decline')).toBe('declined');
    expect(nextSecretRequestState('saved', 'cancel')).toBe('cancelled');
    expect(nextSecretRequestState('declined', 'answer')).toBeNull();
    expect(nextSecretRequestState('expired', 'answer')).toBeNull();
    expect(nextSecretRequestState('delivered', 'decline')).toBeNull();
  });
});

describe('asking', () => {
  test("the owner's runner creates a pending request", async () => {
    const row = (await ask(service()))._unsafeUnwrap();
    expect(row).toMatchObject({ state: 'pending', name: 'STRIPE_KEY', userId: 'alice' });
    expect(row.expiresAt).toBe(new Date(now.getTime() + SECRET_REQUEST_TTL_MS).toISOString());
  });

  test("another user's runner is refused", async () => {
    const error = (
      await ask(service(), { runnerId: 'runner-carol', runnerOwnerId: 'carol' })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
  });

  test('a sandbox runner may ask only for its own thread', async () => {
    sandboxRunners['sbx'] = 'other-thread';
    const error = (
      await ask(service(), { runnerId: 'sbx', runnerOwnerId: 'alice' })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
  });

  test('a reserved name is refused', async () => {
    const error = (await ask(service(), { name: 'GH_TOKEN' }))._unsafeUnwrapErr();
    expect(error.kind).toBe('invalid');
  });

  test('a scratch thread must use file delivery', async () => {
    const svc = service();
    expect(
      (await ask(svc, { threadId: 'scratch', delivery: 'secret' }))._unsafeUnwrapErr().kind,
    ).toBe('invalid');
    expect((await ask(svc, { threadId: 'scratch', delivery: 'file' })).isOk()).toBe(true);
  });

  test('a read-only thread is refused', async () => {
    seedThread(testDb.db, { id: 'ro', projectId: 'p1', userId: 'alice', readOnly: 1 });
    expect((await ask(service(), { threadId: 'ro' }))._unsafeUnwrapErr().kind).toBe('refused');
  });

  test('an archived thread, or one that does not exist, is refused', async () => {
    seedThread(testDb.db, { id: 'old', projectId: 'p1', userId: 'alice', archived: 1 });
    expect((await ask(service(), { threadId: 'old' }))._unsafeUnwrapErr().kind).toBe('refused');
    expect((await ask(service(), { threadId: 'missing' }))._unsafeUnwrapErr().kind).toBe('refused');
  });

  test("a sandbox runner asks for its thread's owner", async () => {
    sandboxRunners['sbx'] = 't1';
    const row = (await ask(service(), { runnerId: 'sbx' }))._unsafeUnwrap();
    expect(row).toMatchObject({ threadId: 't1', userId: 'alice' });
  });

  test('a request without a reason, or with an unknown delivery, is refused', async () => {
    const svc = service();
    expect((await ask(svc, { reason: ' \n ' }))._unsafeUnwrapErr().kind).toBe('invalid');
    expect((await ask(svc, { delivery: 'chat' }))._unsafeUnwrapErr().kind).toBe('invalid');
    expect(testDb.db.select().from(secretRequests).all()).toHaveLength(0);
  });

  test('the reason is kept as one bounded line', async () => {
    const svc = service();
    const row = (await ask(svc, { reason: '  Deploy\n\nto   staging ' }))._unsafeUnwrap();
    expect(row.reason).toBe('Deploy to staging');
    const long = (await ask(svc, { name: 'LONG', reason: 'x'.repeat(5000) }))._unsafeUnwrap();
    expect(long.reason).toHaveLength(SECRET_REQUEST_REASON_MAX_LENGTH);
  });

  test('an owner is asked at most so many times an hour, over all threads', async () => {
    const svc = service();
    for (let i = 0; i < SECRET_REQUEST_MAX_PER_HOUR; i++) {
      const row = (await ask(svc, { name: `KEY_${i}` }))._unsafeUnwrap();
      await svc.decline('alice', 't1', row.id);
    }
    seedThread(testDb.db, { id: 't2', projectId: 'p1', userId: 'alice' });
    const next = { name: 'ONE_MORE', threadId: 't2' };
    expect((await ask(svc, next))._unsafeUnwrapErr().kind).toBe('limited');
    now = new Date(now.getTime() + 60 * 60 * 1000 + 1);
    expect((await ask(svc, next)).isOk()).toBe(true);
  });

  test('a thread holds at most a few pending requests', async () => {
    const svc = service();
    for (let i = 0; i < SECRET_REQUEST_MAX_PENDING_PER_THREAD; i++) {
      expect((await ask(svc, { name: `KEY_${i}` })).isOk()).toBe(true);
    }
    expect((await ask(svc, { name: 'ONE_MORE' }))._unsafeUnwrapErr().kind).toBe('limited');
  });

  test('two parallel asks for one name leave one pending request', async () => {
    const svc = service();
    const [a, b] = await Promise.all([ask(svc), ask(svc)]);
    expect(a._unsafeUnwrap().id).toBe(b._unsafeUnwrap().id);
    const rows = testDb.db.select().from(secretRequests).all();
    expect(rows.map((r) => r.state)).toEqual(['pending']);
  });

  test('parallel asks cannot pass the pending limit', async () => {
    const svc = service();
    const asks = Array.from({ length: SECRET_REQUEST_MAX_PENDING_PER_THREAD + 2 }, (_, i) =>
      ask(svc, { name: `KEY_${i}` }),
    );
    const results = await Promise.all(asks);
    expect(results.filter((r) => r.isOk())).toHaveLength(SECRET_REQUEST_MAX_PENDING_PER_THREAD);
  });

  test('asking again for a pending name reuses that request, renewed, even at the limit', async () => {
    const svc = service();
    for (let i = 0; i < SECRET_REQUEST_MAX_PENDING_PER_THREAD; i++) {
      expect((await ask(svc, { name: `KEY_${i}` })).isOk()).toBe(true);
    }
    const first = (
      await svc.create({
        threadId: 't1',
        runnerId: 'runner-alice',
        runnerOwnerId: 'alice',
        name: 'KEY_0',
        reason: 'Asked again',
        delivery: 'secret',
      })
    )._unsafeUnwrap();
    expect(first.id).toBe('req1');

    now = new Date(now.getTime() + 10 * 60 * 1000);
    const again = (await ask(svc, { name: 'KEY_0', reason: 'Asked a third time' }))._unsafeUnwrap();
    expect(again).toMatchObject({ id: 'req1', state: 'pending', reason: 'Asked a third time' });
    expect(again.expiresAt).toBe(new Date(now.getTime() + SECRET_REQUEST_TTL_MS).toISOString());
    expect(testDb.db.select().from(secretRequests).all()).toHaveLength(
      SECRET_REQUEST_MAX_PENDING_PER_THREAD,
    );
  });

  test('asking again for an answered name makes a new request', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    (await svc.decline('alice', 't1', row.id))._unsafeUnwrap();
    const again = (await ask(svc))._unsafeUnwrap();
    expect(again.id).not.toBe(row.id);
  });
});

describe('asking again for a file the owner already gave', () => {
  const takeAll = (svc: ReturnType<typeof service>) =>
    svc.takeFiles({ threadId: 't1', runnerId: 'runner-alice', runnerOwnerId: 'alice' });

  test('a live file on disk answers with that request, and no card', async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });
    (await takeAll(svc))._unsafeUnwrap();

    now = new Date(now.getTime() + 60 * 60 * 1000);
    const again = (await ask(svc, { delivery: 'file', reason: 'lost it' }))._unsafeUnwrap();

    expect(again.id).toBe(row.id);
    expect(isExistingFile(again)).toBe(true);
    expect(again.state).toBe('delivered');
    expect(fileExpiresAt(again)).toBe(
      new Date(new Date(again.deliveredAt!).getTime() + SECRET_FILE_TTL_MS).toISOString(),
    );
    const rows = testDb.db.select().from(secretRequests).all();
    expect(rows).toHaveLength(1);
    expect(rows.filter((r) => r.state === 'pending')).toHaveLength(0);
  });

  test('an answer the runner has not taken yet is reused too', async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });

    const again = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    expect(again.id).toBe(row.id);
    expect(again.state).toBe('saved');
    expect(isExistingFile(again)).toBe(true);
  });

  test('a file past its lifetime makes a new request', async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });
    (await takeAll(svc))._unsafeUnwrap();

    now = new Date(now.getTime() + SECRET_FILE_TTL_MS + 1000);
    const again = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    expect(again.id).not.toBe(row.id);
    expect(again.state).toBe('pending');
    expect(isExistingFile(again)).toBe(false);
  });

  test('a `secret` delivery, or another thread, never reuses the file', async () => {
    seedThread(testDb.db, { id: 't2', projectId: 'p1', userId: 'alice' });
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });

    const asSecret = (await ask(svc, { delivery: 'secret' }))._unsafeUnwrap();
    expect(asSecret.id).not.toBe(row.id);
    expect(asSecret.state).toBe('pending');
    const elsewhere = (await ask(svc, { threadId: 't2', delivery: 'file' }))._unsafeUnwrap();
    expect(elsewhere.id).not.toBe(row.id);
    expect(elsewhere.state).toBe('pending');
  });
});

describe('the card', () => {
  const card = async (viewer: string, over: Parameters<typeof ask>[1] = {}) => {
    const svc = service();
    const row = (await ask(svc, over))._unsafeUnwrap();
    return (await svc.get(viewer, row.threadId, row.id))._unsafeUnwrap();
  };

  test('the owner may answer, and share when they manage the project', async () => {
    expect(await card('alice')).toMatchObject({
      canAnswer: true,
      canShare: true,
      delivery: 'secret',
      sandbox: false,
      replacesPersonal: false,
    });
  });

  test('another viewer of the thread may neither answer nor share', async () => {
    expect(await card('carol')).toMatchObject({ canAnswer: false, canShare: false });
  });

  test('an owner who does not manage the project cannot share', async () => {
    seedThread(testDb.db, { id: 't-carol', projectId: 'p1', userId: 'carol' });
    const view = await card('carol', {
      threadId: 't-carol',
      runnerId: 'runner-carol',
      runnerOwnerId: 'carol',
    });
    expect(view).toMatchObject({ canAnswer: true, canShare: false });
  });

  test('a file is never shared, nor replaces a secret', async () => {
    expect(await card('alice', { delivery: 'file' })).toMatchObject({
      canAnswer: true,
      canShare: false,
      delivery: 'file',
      replacesPersonal: false,
    });
  });

  test('says when the answer takes the place of a personal secret of that name', async () => {
    const svc = service();
    const first = (await ask(svc))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: first.id, value: VALUE });
    expect((await svc.get('alice', 't1', first.id))._unsafeUnwrap()).toMatchObject({
      canAnswer: false,
      canShare: false,
    });
    const again = (await ask(svc))._unsafeUnwrap();
    expect((await svc.get('alice', 't1', again.id))._unsafeUnwrap().replacesPersonal).toBe(true);
  });

  test('says when the thread runs in a sandbox', async () => {
    seedThread(testDb.db, { id: 'box', projectId: 'p1', userId: 'alice', runtime: 'sandbox' });
    expect((await card('alice', { threadId: 'box' })).sandbox).toBe(true);
  });

  test('a request is not found through another thread', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    expect((await svc.get('alice', 'scratch', row.id))._unsafeUnwrapErr().kind).toBe('not-found');
  });
});

describe('answering', () => {
  test('sharing and sandbox use are the choices of the owner, off when not made', async () => {
    const svc = service();
    const stored = async (
      name: string,
      choices: { shared?: boolean; allowInSandbox?: boolean },
    ) => {
      const row = (await ask(svc, { name }))._unsafeUnwrap();
      const answer = { threadId: 't1', requestId: row.id, value: VALUE, ...choices };
      (await svc.answer('alice', answer))._unsafeUnwrap();
      const secret = testDb.db
        .select()
        .from(projectSecrets)
        .where(eq(projectSecrets.name, name))
        .all()[0];
      return { scope: secret.scope, sandbox: Boolean(secret.allowInSandbox) };
    };
    expect(await stored('PLAIN', {})).toEqual({ scope: 'user', sandbox: false });
    expect(await stored('SHARED', { shared: true })).toEqual({ scope: 'project', sandbox: false });
    expect(await stored('BOXED', { allowInSandbox: true })).toEqual({
      scope: 'user',
      sandbox: true,
    });
  });

  test('an empty value is refused and the request stays open', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    const answer = { threadId: 't1', requestId: row.id, value: '' };
    expect((await svc.answer('alice', answer))._unsafeUnwrapErr().kind).toBe('invalid');
    expect((await svc.get('alice', 't1', row.id))._unsafeUnwrap().state).toBe('pending');
  });

  test('only the owner declines, and only while it waits', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    expect((await svc.decline('carol', 't1', row.id))._unsafeUnwrapErr().kind).toBe('not-found');
    expect((await svc.decline('alice', 't1', row.id)).isOk()).toBe(true);
    expect((await svc.decline('alice', 't1', row.id))._unsafeUnwrapErr().kind).toBe('conflict');
  });

  test('a `secret` answer becomes the owner personal secret, described by the reason', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    const view = (
      await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE })
    )._unsafeUnwrap();
    await settle();

    expect(view.state).toBe('delivered');
    const [secret] = testDb.db.select().from(projectSecrets).all();
    expect(secret).toMatchObject({
      name: 'STRIPE_KEY',
      scope: 'user',
      userId: 'alice',
      description: 'Run the billing integration tests',
    });
    expect(secret.ciphertext).not.toContain(VALUE);
    const [request] = testDb.db.select().from(secretRequests).all();
    expect(request.ciphertext).toBeNull();
    expect(followUps).toHaveLength(1);
    expect(followUps[0].content).toContain('$STRIPE_KEY');
    expect(followUps[0].content).not.toContain(VALUE);
    expect(JSON.stringify(view)).not.toContain(VALUE);
  });

  test('a `file` answer is kept encrypted until the runner takes it, once', async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });
    await settle();

    const [saved] = testDb.db.select().from(secretRequests).all();
    expect(saved.state).toBe('saved');
    expect(saved.ciphertext).not.toContain(VALUE);
    expect(followUps[0].content).toContain(`$FUNNY_SECRET_FILES_DIR/${row.id}`);
    expect(followUps[0].content).not.toContain(VALUE);

    const taken = (
      await svc.takeFiles({ threadId: 't1', runnerId: 'runner-alice', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(taken).toEqual([{ requestId: row.id, name: 'STRIPE_KEY', value: VALUE }]);
    const [delivered] = testDb.db.select().from(secretRequests).all();
    expect(delivered.state).toBe('delivered');
    expect(delivered.ciphertext).toBeNull();

    const again = (
      await svc.takeFiles({ threadId: 't1', runnerId: 'runner-alice', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(again).toEqual([]);
  });

  test("another user's runner cannot take a file value", async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });
    const error = (
      await svc.takeFiles({ threadId: 't1', runnerId: 'runner-carol', runnerOwnerId: 'carol' })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
  });

  test('only the thread owner answers', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    const error = (
      await svc.answer('carol', { threadId: 't1', requestId: row.id, value: VALUE })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('not-found');
    expect(testDb.db.select().from(projectSecrets).all()).toHaveLength(0);
  });

  test('two answers at once store exactly one', async () => {
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    const [a, b] = await Promise.all([
      svc.answer('alice', { threadId: 't1', requestId: row.id, value: 'first-value-1' }),
      svc.answer('alice', { threadId: 't1', requestId: row.id, value: 'second-value' }),
    ]);
    expect([a.isOk(), b.isOk()].filter(Boolean)).toHaveLength(1);
    expect((a.isErr() ? a : b)._unsafeUnwrapErr().kind).toBe('conflict');
  });

  test('a shared answer needs `manage`: a refused save reopens the request', async () => {
    seedThread(testDb.db, { id: 't-carol', projectId: 'p1', userId: 'carol' });
    const svc = service();
    const row = (
      await ask(svc, { threadId: 't-carol', runnerId: 'runner-carol', runnerOwnerId: 'carol' })
    )._unsafeUnwrap();
    const error = (
      await svc.answer('carol', {
        threadId: 't-carol',
        requestId: row.id,
        value: VALUE,
        shared: true,
      })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('forbidden');
    const [request] = testDb.db
      .select()
      .from(secretRequests)
      .where(eq(secretRequests.id, row.id))
      .all();
    expect(request.state).toBe('pending');
  });

  test('declining tells the agent not to ask in the chat', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    expect((await svc.decline('alice', 't1', row.id))._unsafeUnwrap().state).toBe('declined');
    await settle();
    expect(followUps[0].content).toContain('Do not ask for it in the chat');
    expect(
      (await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE })).isErr(),
    ).toBe(true);
  });
});

describe('ending', () => {
  test('a request expires after its time and takes no answer', async () => {
    const svc = service();
    const row = (await ask(svc))._unsafeUnwrap();
    now = new Date(now.getTime() + SECRET_REQUEST_TTL_MS + 1);
    expect((await svc.expireDue())._unsafeUnwrap()).toBe(1);
    await settle();
    expect(followUps[0].content).toContain('expired');
    const error = (
      await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE })
    )._unsafeUnwrapErr();
    expect(error.kind).toBe('conflict');
  });

  test('asking for a name with the other delivery replaces its pending request', async () => {
    const svc = service();
    const asSecret = (await ask(svc, { name: 'BACKUP_KEY' }))._unsafeUnwrap();
    const other = (await ask(svc, { name: 'OTHER_KEY' }))._unsafeUnwrap();
    const asFile = (await ask(svc, { name: 'BACKUP_KEY', delivery: 'file' }))._unsafeUnwrap();
    expect(asFile.id).not.toBe(asSecret.id);

    const state = (id: string) =>
      testDb.db.select().from(secretRequests).where(eq(secretRequests.id, id)).all()[0].state;
    expect(state(asSecret.id)).toBe('cancelled');
    expect(state(asFile.id)).toBe('pending');
    expect(state(other.id)).toBe('pending');
    const replaced = (
      await svc.answer('alice', { threadId: 't1', requestId: asSecret.id, value: VALUE })
    )._unsafeUnwrapErr();
    expect(replaced.kind).toBe('conflict');

    (
      await svc.answer('alice', { threadId: 't1', requestId: asFile.id, value: VALUE })
    )._unsafeUnwrap();
    now = new Date(now.getTime() + SECRET_REQUEST_TTL_MS + 1);
    expect((await svc.expireDue())._unsafeUnwrap()).toBe(1);
    await settle();
    const expired = followUps.filter((f) => f.content.includes('expired'));
    expect(expired.map((f) => f.content)).toEqual([expect.stringContaining('OTHER_KEY')]);
  });

  test('archiving cancels pending requests and wipes untaken values', async () => {
    const svc = service();
    const pending = (await ask(svc, { name: 'A_KEY' }))._unsafeUnwrap();
    const answered = (await ask(svc, { name: 'B_KEY', delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: answered.id, value: VALUE });
    expect((await svc.cancelForThread('t1'))._unsafeUnwrap()).toBe(2);
    const rows = testDb.db.select().from(secretRequests).all();
    expect(rows.map((r) => r.state)).toEqual(['cancelled', 'cancelled']);
    expect(rows.every((r) => r.ciphertext === null)).toBe(true);
    expect(pending.id).not.toBe(answered.id);
  });
});

describe('audit', () => {
  test('entries name the secret and never carry the value', async () => {
    const spy = spyOn(log, 'info');
    const svc = service();
    const row = (await ask(svc, { delivery: 'file' }))._unsafeUnwrap();
    await svc.answer('alice', { threadId: 't1', requestId: row.id, value: VALUE });
    await svc.takeFiles({ threadId: 't1', runnerId: 'runner-alice', runnerOwnerId: 'alice' });
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    expect(logged).toContain('secret_request.created');
    expect(logged).toContain('secret_request.answered');
    expect(logged).toContain('secret_request.delivered');
    expect(logged).not.toContain(VALUE);
  });
});

describe('outcome follow-ups', () => {
  test('name the variable or file, never a value', () => {
    const row = { id: 'r1', name: 'API_KEY', delivery: 'secret', shared: 1 };
    expect(outcomeFollowUp(row, 'delivered')).toContain('a shared project secret');
    expect(outcomeFollowUp({ ...row, delivery: 'file' }, 'delivered')).toContain(
      '$FUNNY_SECRET_FILES_DIR/r1',
    );
  });
});
