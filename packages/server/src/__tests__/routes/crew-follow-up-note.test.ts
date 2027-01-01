/**
 * The message route gives an orchestrator its wakes again only when its OWNER
 * wrote and the runner took it (openspec orchestrator-crew-wake, D6): not for a
 * steer sharee's follow-up, nor for a refused one.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeEach, describe, expect, test } from 'bun:test';

import { Hono } from 'hono';

import type { ServerEnv } from '../../lib/types.js';
import { noteCrewOwnerFollowUp } from '../../routes/threads.js';
import { buildThread } from '../helpers/builders-routes.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

describe('crew follow-up note', () => {
  let testDb: ReturnType<typeof createTestDb>;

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
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
    seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
    testDb.db
      .insert(testDb.schema.threadCrews)
      .values({ threadId: 't1', wakesLeft: 0, createdAt: '2027-01-01T00:00:00.000Z' })
      .run();
  });

  async function wakesAfter(caller: string, runnerStatus: number) {
    const app = new Hono<ServerEnv>();
    app.post(
      '/api/threads/:id/message',
      async (c, next) => {
        c.set('userId', caller);
        c.set('thread', buildThread({ id: 't1', userId: 'alice' }));
        await next();
      },
      noteCrewOwnerFollowUp,
      () => Response.json({}, { status: runnerStatus }),
    );
    await app.request('/api/threads/t1/message', { method: 'POST' });
    return testDb.db.select().from(testDb.schema.threadCrews).get()?.wakesLeft;
  }

  test.each([
    ["the owner's accepted follow-up", 'alice', 200, 50],
    ["a steer sharee's follow-up", 'bob', 200, 0],
    ['a follow-up the runner refused', 'alice', 502, 0],
  ] as const)('%s', async (_name, caller, status, expected) => {
    expect(await wakesAfter(caller, status)).toBe(expected);
  });
});
