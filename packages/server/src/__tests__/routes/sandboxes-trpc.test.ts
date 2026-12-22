/**
 * The `sandboxes.list` tRPC procedure: a user sees only their own sandboxes
 * that exist at a provider, with their thread and project.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { threadSandboxes } from '../../db/schema.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedThread } from '../helpers/test-db.js';

describe('sandboxes.list', () => {
  let t: TestApp;

  const list = async (userId: string) => {
    const res = await t.app.request('/api/trpc/sandboxes.list', {
      headers: { 'X-Test-User-Id': userId },
    });
    return { status: res.status, body: await res.json() };
  };

  const seedSandbox = (threadId: string, userId: string, state: string, createdAt: string) =>
    t.db
      .insert(threadSandboxes)
      .values({
        threadId,
        userId,
        connectionId: 'removed',
        provider: 'railway',
        sandboxId: `machine-${threadId}`,
        llmTokenHash: `hash-${threadId}`,
        sizeId: 'small',
        state,
        createdAt,
        updatedAt: createdAt,
      })
      .run();

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.delete(threadSandboxes).run();
  });

  test("lists the caller's awake and sleeping sandboxes, newest first", async () => {
    seedProject(t.db, { id: 'p1', name: 'demo', userId: 'alice' });
    for (const id of ['t-run', 't-sleep', 't-failed', 't-lost']) {
      seedThread(t.db, { id, projectId: 'p1', userId: 'alice', title: `Title ${id}` });
    }
    seedSandbox('t-sleep', 'alice', 'stopped', '2026-12-22T10:00:00.000Z');
    seedSandbox('t-run', 'alice', 'running', '2026-12-22T11:00:00.000Z');
    seedSandbox('t-failed', 'alice', 'failed', '2026-12-22T12:00:00.000Z');
    seedSandbox('t-lost', 'alice', 'lost', '2026-12-22T12:00:00.000Z');
    seedSandbox('t-bob', 'bob', 'running', '2026-12-22T12:00:00.000Z');

    const { status, body } = await list('alice');

    expect(status).toBe(200);
    expect(body.result.data).toEqual([
      {
        threadId: 't-run',
        threadTitle: 'Title t-run',
        projectId: 'p1',
        projectName: 'demo',
        provider: 'railway',
        connectionLabel: null,
        state: 'running',
        createdAt: '2026-12-22T11:00:00.000Z',
      },
      expect.objectContaining({ threadId: 't-sleep', state: 'stopped' }),
    ]);
  });

  test('keeps a machine whose thread is already gone', async () => {
    seedSandbox('t-gone', 'alice', 'running', '2026-12-22T11:00:00.000Z');

    const { body } = await list('alice');

    expect(body.result.data).toEqual([
      expect.objectContaining({ threadId: 't-gone', threadTitle: null, projectName: null }),
    ]);
  });
});
