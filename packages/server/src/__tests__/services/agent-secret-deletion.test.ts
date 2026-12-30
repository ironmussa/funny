/**
 * `funny_delete_secret` on the server (`services/agent-secret-deletion.ts`):
 * who may ask, decided from the stored thread, that nothing goes before the
 * owner approves, and which secret goes then. Real database, access rule,
 * secret requests and project secrets; fake keyring, recorded follow-ups.
 */
process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { projectSecrets, secretRequests } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { createAgentSecretDeletion } from '../../services/agent-secret-deletion.js';
import { loadThreadRow } from '../../services/factory/engine/index.js';
import { projectAccessAllows } from '../../services/project-access.js';
import { createProjectSecretsService, removeNamedSecret } from '../../services/project-secrets.js';
import { createSecretRequestsService } from '../../services/secret-requests/service.js';
import { lineHasSteerShare } from '../../services/thread-lineage.js';
import { createTestDb, seedProject, seedProjectMember, seedThread } from '../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let requests: ReturnType<typeof createSecretRequestsService>;
let followUps: string[] = [];
let now = new Date('2026-12-30T10:00:00.000Z');
const crypto = {
  encrypt: () => 'ciphertext',
  decrypt: () => null,
  isEncryptedWithActiveKey: () => true,
};
const secrets = createProjectSecretsService({ crypto });

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  followUps = [];
  now = new Date('2026-12-30T10:00:00.000Z');
  let ids = 0;
  requests = createSecretRequestsService({
    db: testDb.db,
    newId: () => `req${++ids}`,
    now: () => now,
    crypto,
    sandboxThreadOfRunner: async () => null,
    setProjectSecret: (userId, input) => secrets.set(userId, input),
    removeProjectSecret: (userId, target) => removeNamedSecret(secrets, userId, target),
    canManageProject: (userId, projectId) => projectAccessAllows(userId, projectId, 'manage'),
    postFollowUp: async (_ownerId, _threadId, content) => {
      followUps.push(content);
    },
  });
  // alice owns p1; carol is a contributor, who may not change shared secrets.
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  seedProjectMember(testDb.db, { projectId: 'p1', userId: 'carol', role: 'member' });
  seedThread(testDb.db, { id: 't-alice', projectId: 'p1', userId: 'alice' });
  seedThread(testDb.db, { id: 't-carol', projectId: 'p1', userId: 'carol' });
});

const save = async (userId: string, scope: 'user' | 'project', name = 'API_KEY') =>
  (
    await secrets.set(userId, {
      projectId: 'p1',
      scope,
      name,
      value: 'value',
      allowInSandbox: true,
    })
  )._unsafeUnwrap();

const remaining = () =>
  testDb.db
    .select()
    .from(projectSecrets)
    .all()
    .map((row) => `${row.scope}:${row.userId}:${row.name}`)
    .sort();

const ask = (
  scope: string,
  { threadId = 't-alice', owner = 'alice', name = 'API_KEY', sandboxRunner = false } = {},
) =>
  createAgentSecretDeletion({
    loadThread: loadThreadRow,
    sandboxThreadOfRunner: async () => (sandboxRunner ? threadId : null),
    hasSteerShare: lineHasSteerShare,
    secrets: () => secrets,
    mayDelete: (userId, projectId, wanted) =>
      projectAccessAllows(userId, projectId, wanted === 'project' ? 'manage' : 'steer'),
    requests: () => requests,
  })({ threadId, runnerId: 'r1', runnerOwnerId: owner, name, scope, reason: 'rotated' });

const approve = (requestId: string, userId = 'alice', threadId = 't-alice') =>
  requests.approveDeletion(userId, threadId, requestId);

const stateOf = (id: string) =>
  testDb.db
    .select()
    .from(secretRequests)
    .all()
    .find((row) => row.id === id)?.state;

describe('the owner decides', () => {
  test('asking deletes nothing; approving does, once, and the agent is told', async () => {
    await save('alice', 'user');
    await save('alice', 'project');
    const { id, otherScopeRemains } = (await ask('user'))._unsafeUnwrap();
    expect(otherScopeRemains).toBe(true);
    expect(remaining()).toHaveLength(2);
    expect((await requests.get('alice', 't-alice', id))._unsafeUnwrap()).toMatchObject({
      delivery: 'delete',
      shared: false,
      reason: 'rotated',
      canAnswer: true,
    });

    expect((await approve(id))._unsafeUnwrap()).toMatchObject({
      state: 'delivered',
      canAnswer: false,
    });
    expect(remaining()).toEqual(['project::API_KEY']);
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toContain('was approved: it is deleted');
    expect((await approve(id))._unsafeUnwrapErr().kind).toBe('conflict');
  });

  test('declined or expired, the secret stays', async () => {
    await save('alice', 'user');
    const first = (await ask('user'))._unsafeUnwrap();
    (await requests.decline('alice', 't-alice', first.id))._unsafeUnwrap();
    expect((await approve(first.id))._unsafeUnwrapErr().kind).toBe('conflict');

    const second = (await ask('user'))._unsafeUnwrap();
    now = new Date(now.getTime() + 31 * 60 * 1000);
    expect((await approve(second.id))._unsafeUnwrapErr().kind).toBe('conflict');
    expect(stateOf(second.id)).toBe('expired');
    expect(remaining()).toEqual(['user:alice:API_KEY']);
    expect(followUps.every((text) => text.includes('it was not deleted'))).toBe(true);
  });

  test('nobody else approves, and a value is not an answer to it', async () => {
    await save('alice', 'project');
    const { id } = (await ask('project'))._unsafeUnwrap();
    expect((await approve(id, 'carol'))._unsafeUnwrapErr().kind).toBe('not-found');
    const answered = await requests.answer('alice', {
      threadId: 't-alice',
      requestId: id,
      value: 'a value',
    });
    expect(answered._unsafeUnwrapErr().kind).toBe('invalid');
    expect(stateOf(id)).toBe('pending');
    expect(remaining()).toHaveLength(1);
  });

  test('a request for a value cannot be approved as a deletion', async () => {
    await save('alice', 'user');
    const row = (
      await requests.create({
        threadId: 't-alice',
        runnerId: 'r1',
        runnerOwnerId: 'alice',
        name: 'API_KEY',
        reason: 'tests',
        delivery: 'secret',
      })
    )._unsafeUnwrap();
    expect((await approve(row.id))._unsafeUnwrapErr().kind).toBe('invalid');
    expect(remaining()).toHaveLength(1);
  });

  test('a failed deletion leaves the request open', async () => {
    await save('alice', 'user');
    const { id } = (await ask('user'))._unsafeUnwrap();
    testDb.db.delete(projectSecrets).run();
    expect((await approve(id))._unsafeUnwrapErr().kind).toBe('not-found');
    expect(stateOf(id)).toBe('pending');
    expect(followUps).toEqual([]);
  });

  test('asking again reuses the card; the other scope gets its own, in its place', async () => {
    await save('alice', 'user');
    await save('alice', 'project');
    const first = (await ask('user'))._unsafeUnwrap();
    expect((await ask('user'))._unsafeUnwrap().id).toBe(first.id);
    const shared = (await ask('project'))._unsafeUnwrap();
    expect(shared.id).not.toBe(first.id);
    expect(stateOf(first.id)).toBe('cancelled');
    (await approve(shared.id))._unsafeUnwrap();
    expect(remaining()).toEqual(['user:alice:API_KEY']);
  });
});

describe('which secret is asked about', () => {
  test('a shared secret is not deleted for a personal one that does not exist', async () => {
    await save('alice', 'project');
    const error = (await ask('user'))._unsafeUnwrapErr();
    expect(error.kind).toBe('not-found');
    expect(error.message).toContain('There is a shared one');
    expect(remaining()).toEqual(['project::API_KEY']);
  });

  test("another member's personal secret reads as missing", async () => {
    await save('carol', 'user');
    const error = (await ask('user'))._unsafeUnwrapErr();
    expect(error).toEqual({
      kind: 'not-found',
      message: 'This project has no personal secret named API_KEY.',
    });
    expect(remaining()).toEqual(['user:carol:API_KEY']);
  });

  test('an unknown scope is refused', async () => {
    await save('alice', 'user');
    expect((await ask('everything'))._unsafeUnwrapErr().kind).toBe('invalid');
    expect(remaining()).toHaveLength(1);
  });

  test('the audit record names the thread that asked', async () => {
    await save('alice', 'user');
    const info = spyOn(log, 'info');
    try {
      const { id } = (await ask('user'))._unsafeUnwrap();
      (await approve(id))._unsafeUnwrap();
      expect(info).toHaveBeenCalledWith(
        '[AUDIT] secret.delete',
        expect.objectContaining({ threadId: 't-alice', secretName: 'API_KEY' }),
      );
    } finally {
      info.mockRestore();
    }
  });
});

describe('who may ask', () => {
  test('a contributor asks about their own secret, not the shared one', async () => {
    await save('alice', 'project');
    await save('carol', 'user');
    const carol = { threadId: 't-carol', owner: 'carol' };
    expect((await ask('project', carol))._unsafeUnwrapErr().kind).toBe('forbidden');
    const { id } = (await ask('user', carol))._unsafeUnwrap();
    expect((await approve(id, 'carol', 't-carol')).isOk()).toBe(true);
    expect(remaining()).toEqual(['project::API_KEY']);
  });

  test.each([
    ['a sandbox thread', { runtime: 'sandbox' }, 'sandbox'],
    ['a read-only thread', { readOnly: 1 }, 'read-only'],
    ['a scratch thread', { isScratch: 1, projectId: null }, 'need a thread in a project'],
    ['a factory thread', { source: 'factory' }, 'the factory started'],
    ['an automation thread', { source: 'automation' }, 'an automation started'],
  ] as const)('%s is refused', async (_name, fields, words) => {
    await save('alice', 'user');
    seedThread(testDb.db, { id: 'x', projectId: 'p1', userId: 'alice', ...fields });
    const error = (await ask('user', { threadId: 'x' }))._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
    expect(error.message).toContain(words);
    expect(remaining()).toHaveLength(1);
  });

  test("a sandbox runner, another user's runner and a steer-shared thread are refused", async () => {
    await save('alice', 'user');
    expect((await ask('user', { sandboxRunner: true }))._unsafeUnwrapErr().kind).toBe('refused');
    expect((await ask('user', { owner: 'carol' }))._unsafeUnwrapErr().kind).toBe('refused');

    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 't-alice',
      sharedWithUserId: 'carol',
      sharedByUserId: 'alice',
      level: 'steer',
    });
    const error = (await ask('user'))._unsafeUnwrapErr();
    expect(error.message).toContain('shared for steering');
    expect(remaining()).toHaveLength(1);
  });
});
