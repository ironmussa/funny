/**
 * Per-step secret allow-list filtering in `resolveThreadSecrets` (openspec
 * factory-definition-and-measurement, task 3.3).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { createProjectSecretsService } from '../../../services/project-secrets.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let currentAllowList: readonly string[] | null = null;
let idCounter = 0;

function makeService() {
  return createProjectSecretsService({
    newId: () => `sec-${++idCounter}`,
    now: () => new Date('2026-12-10T00:00:00.000Z'),
    crypto: {
      encrypt: (v) => `enc:${v}`,
      decrypt: (v) => v.replace(/^enc:/, ''),
      isEncryptedWithActiveKey: () => true,
    },
    sandboxThreadOfRunner: async () => null,
    secretAllowListForThread: async () => currentAllowList,
  });
}

describe('resolveThreadSecrets with stage secret allow-list', () => {
  beforeEach(async () => {
    currentAllowList = null;
    idCounter = 0;
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
    testDb.db
      .insert(testDb.schema.threads)
      .values({
        id: 't1',
        projectId: 'p1',
        userId: 'alice',
        title: 'Implement #1',
        mode: 'worktree',
        status: 'running',
        stage: 'in_progress',
        provider: 'claude',
        model: 'sonnet',
        permissionMode: 'autoEdit',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as typeof testDb.schema.threads.$inferInsert)
      .run();

    const svc = makeService();
    (
      await svc.set('alice', {
        projectId: 'p1',
        scope: 'project',
        name: 'NPM_TOKEN',
        value: 'npm-secret',
        allowInSandbox: true,
      })
    )._unsafeUnwrap();
    (
      await svc.set('alice', {
        projectId: 'p1',
        scope: 'project',
        name: 'STRIPE_KEY',
        value: 'stripe-secret',
        allowInSandbox: true,
      })
    )._unsafeUnwrap();
  });

  test('delivers all secrets when allow-list is null, only listed secrets when set, none when empty, and updates for a later step on the same thread', async () => {
    const svc = makeService();

    // Omitted (null): all secrets delivered as before.
    currentAllowList = null;
    const all = (
      await svc.resolveThreadSecrets({ threadId: 't1', runnerId: 'r1', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(all.map((s) => s.name)).toEqual(['NPM_TOKEN', 'STRIPE_KEY']);

    // Allow-list with one secret.
    currentAllowList = ['NPM_TOKEN'];
    const filtered = (
      await svc.resolveThreadSecrets({ threadId: 't1', runnerId: 'r1', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(filtered.map((s) => s.name)).toEqual(['NPM_TOKEN']);

    // Empty allow-list: delivers none.
    currentAllowList = [];
    const none = (
      await svc.resolveThreadSecrets({ threadId: 't1', runnerId: 'r1', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(none).toEqual([]);

    // Later fix step on the same thread with a different list.
    currentAllowList = ['STRIPE_KEY'];
    const fixStep = (
      await svc.resolveThreadSecrets({ threadId: 't1', runnerId: 'r1', runnerOwnerId: 'alice' })
    )._unsafeUnwrap();
    expect(fixStep.map((s) => s.name)).toEqual(['STRIPE_KEY']);
  });
});
