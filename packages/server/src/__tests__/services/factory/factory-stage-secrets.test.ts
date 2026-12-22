/**
 * Per-step secret allow-list filtering in `resolveThreadSecrets` (openspec
 * factory-definition-and-measurement, task 3.3).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { createProjectSecretsService } from '../../../services/project-secrets.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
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
  });
}

/** What the thread's stage allows it now, as stored. */
function stageAllows(stored: string | null) {
  testDb.db
    .update(testDb.schema.threads)
    .set({ stageEnvironment: stored })
    .where(eq(testDb.schema.threads.id, 't1'))
    .run();
}

async function delivered(): Promise<string[]> {
  const secrets = await makeService().resolveThreadSecrets({
    threadId: 't1',
    runnerId: 'r1',
    runnerOwnerId: 'alice',
  });
  return secrets._unsafeUnwrap().map((secret) => secret.name);
}

describe('resolveThreadSecrets with stage secret allow-list', () => {
  beforeEach(async () => {
    idCounter = 0;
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

  test('delivers what the stage stored on the thread allows, as it is at each start', async () => {
    expect(await delivered()).toEqual(['NPM_TOKEN', 'STRIPE_KEY']);
    stageAllows('{"secrets":["NPM_TOKEN"]}');
    expect(await delivered()).toEqual(['NPM_TOKEN']);
    stageAllows('{"secrets":[]}');
    expect(await delivered()).toEqual([]);
    // A later step on the same thread, with another list, then one without.
    stageAllows('{"secrets":["STRIPE_KEY"]}');
    expect(await delivered()).toEqual(['STRIPE_KEY']);
    stageAllows('{}');
    expect(await delivered()).toEqual(['NPM_TOKEN', 'STRIPE_KEY']);
  });

  test('a stored environment that cannot be read delivers nothing', async () => {
    stageAllows('{"secrets":');
    expect(await delivered()).toEqual([]);
  });
});
