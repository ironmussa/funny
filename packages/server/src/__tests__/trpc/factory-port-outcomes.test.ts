/**
 * `factory.outcomes` port tests (openspec factory-definition-and-measurement, task 1.5):
 * - answers the caller's own factory breakdown for the window;
 * - returns 404 to a user without a role on the project;
 * - covers every run in the window regardless of state/filters.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { createFactoryRunsRepository } from '../../services/factory/runs/index.js';
import { factoryPort } from '../../trpc/ports/factory.js';
import { createTestDb, seedProject } from '../helpers/test-db.js';

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const now = new Date().toISOString();
  testDb.db
    .insert(testDb.schema.factorySettings)
    .values({
      id: 'f-alice',
      projectId: 'p1',
      userId: 'alice',
      enabled: 1,
      createdAt: now,
      updatedAt: now,
    } as typeof testDb.schema.factorySettings.$inferInsert)
    .run();
});

describe('factoryPort.outcomes', () => {
  test('returns outcome breakdown for the member’s own factory across all run states', async () => {
    const runs = createFactoryRunsRepository();
    const r1 = (
      await runs.start({ factoryId: 'f-alice', issueNumber: 1, threadIds: ['t1'], state: 'merged' })
    )._unsafeUnwrap();
    (
      await runs.update(r1.id, {
        flowSource: 'repository',
        flowCommit: 'sha-1',
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't1',
            provider: 'claude',
            model: 'sonnet',
            effort: null,
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
      })
    )._unsafeUnwrap();

    const r2 = (
      await runs.start({ factoryId: 'f-alice', issueNumber: 2, threadIds: ['t2'], state: 'failed' })
    )._unsafeUnwrap();
    (
      await runs.update(r2.id, {
        flowSource: 'repository',
        flowCommit: 'sha-1',
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't2',
            provider: 'claude',
            model: 'sonnet',
            effort: null,
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
      })
    )._unsafeUnwrap();

    const result = (await factoryPort.outcomes('alice', 'p1', 30))._unsafeUnwrap();
    expect(result.windowDays).toBe(30);
    expect(result.totalRuns).toBe(2);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      step: 'implement',
      provider: 'claude',
      model: 'sonnet',
      flowVersion: 'sha-1',
      runs: 2,
      mergedRuns: 1,
    });
  });

  test('returns 404 to a user without a role on the project', async () => {
    const result = await factoryPort.outcomes('stranger', 'p1', 30);
    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().status).toBe(404);
  });
});
