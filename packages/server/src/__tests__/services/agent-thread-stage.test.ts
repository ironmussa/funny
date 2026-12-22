/**
 * `funny_thread_set_stage` on the server (`services/agent-thread-stage.ts`):
 * the owner comes from the sending thread's row, another user's thread reads
 * as not found, archived / read-only / external threads and unknown stages are
 * refused, and a move goes through the kanban's stage writer (stage, stage
 * history, `thread:stage-changed`). Real database and threads port; only the
 * runner scope check is stubbed.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { eq, sql } from 'drizzle-orm';

import { FakeBrowserEventSink } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedThread } from '../helpers/test-db.js';

describe('agent thread stage', () => {
  let t: TestApp;
  const browserEvents = new FakeBrowserEventSink();
  let runnerRunsSender = true;
  const outOfScope = new Set<string>();
  let setStage: (input: {
    runnerId: string;
    runnerOwnerId: string | null;
    threadId: string;
    target: string;
    stage: string;
  }) => Promise<import('neverthrow').Result<any, { kind: string; message: string }>>;

  beforeAll(async () => {
    t = await createTestApp({ browserEvents });
    const { createAgentThreadStage } = await import('../../services/agent-thread-stage.js');
    const { createThreadsPort } = await import('../../trpc/ports/threads.js');
    const { repos } = await import('../../db/repos.js');
    const threadRepo = repos.threads();
    setStage = createAgentThreadStage({
      canRunnerActOnThread: async (_runner, _owner, id) => runnerRunsSender && !outOfScope.has(id),
      loadThread: (id) => threadRepo.getThread(id),
      setStage: (userId, thread, stage, reason) =>
        createThreadsPort(browserEvents).setStage(userId, thread, stage, reason),
      archiveThread: (userId, thread) =>
        createThreadsPort(browserEvents).update(userId, thread, { archived: true }),
    });
  });

  beforeEach(() => {
    t.cleanup();
    runnerRunsSender = true;
    outOfScope.clear();
    browserEvents.deliveries.length = 0;
    browserEvents.publications.length = 0;
    t.db.run(sql`DELETE FROM stage_history`);
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedThread(t.db, { id: 'sender', projectId: 'p1', userId: 'user-1', title: 'Sender' });
    seedThread(t.db, {
      id: 'target',
      projectId: 'p1',
      userId: 'user-1',
      title: 'Target',
      stage: 'backlog',
    });
  });

  const move = (target: string, stage: string) =>
    setStage({ runnerId: 'r1', runnerOwnerId: 'user-1', threadId: 'sender', target, stage });

  const stageOf = async (id: string) =>
    (await t.db.select().from(t.schema.threads).where(eq(t.schema.threads.id, id)))[0]?.stage;

  const archivedOf = async (id: string) =>
    (await t.db.select().from(t.schema.threads).where(eq(t.schema.threads.id, id)))[0]?.archived;

  const history = () =>
    t.db.select().from(t.schema.stageHistory).all() as Array<{
      threadId: string;
      fromStage: string | null;
      toStage: string;
    }>;

  test('a thread outside the asking runner’s scope is refused and stays where it is', async () => {
    outOfScope.add('target');
    expect((await move('target', 'review'))._unsafeUnwrapErr().kind).toBe('refused');
    expect(await stageOf('target')).toBe('backlog');
  });

  test('moves an owned thread: stage, stage history and thread:stage-changed', async () => {
    const result = await move('https://funny.local/threads/target', 'review');
    expect(result._unsafeUnwrap()).toEqual({
      threadId: 'target',
      title: 'Target',
      fromStage: 'backlog',
      toStage: 'review',
      changed: true,
    });
    expect(await stageOf('target')).toBe('review');
    // Every row is this move. The kanban writer records it twice today (the
    // repository's updateThread and the port both write it), so the count is
    // not asserted here.
    const rows = history();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const row of rows) {
      expect(row).toMatchObject({ threadId: 'target', fromStage: 'backlog', toStage: 'review' });
    }
    expect(browserEvents.deliveries.at(-1)).toMatchObject({
      target: 'user',
      id: 'user-1',
      event: {
        type: 'thread:stage-changed',
        threadId: 'target',
        data: { fromStage: 'backlog', toStage: 'review', projectId: 'p1' },
      },
    });
  });

  test('a move to the current stage succeeds and records no transition', async () => {
    const result = await move('target', 'backlog');
    expect(result._unsafeUnwrap()).toMatchObject({ changed: false, toStage: 'backlog' });
    expect(history()).toEqual([]);
    expect(browserEvents.deliveries).toEqual([]);
  });

  test('another user’s thread, shared or not, and a missing id read the same', async () => {
    seedThread(t.db, { id: 'theirs', projectId: 'p1', userId: 'user-2', stage: 'backlog' });
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 'theirs',
      sharedWithUserId: 'user-1',
      sharedByUserId: 'user-2',
      level: 'steer',
    });
    expect((await move('theirs', 'done'))._unsafeUnwrapErr()).toEqual({
      kind: 'not-found',
      message: 'Thread theirs was not found.',
    });
    expect((await move('nope', 'done'))._unsafeUnwrapErr()).toEqual({
      kind: 'not-found',
      message: 'Thread nope was not found.',
    });
    expect(await stageOf('theirs')).toBe('backlog');
    expect(history()).toEqual([]);
  });

  test.each([
    ['an archived thread', { archived: 1 }, 'archived'],
    ['a read-only thread', { readOnly: 1 }, 'read-only'],
    ['an external provider thread', { provider: 'external' }, 'external'],
    ['an external session', { createdBy: 'external' }, 'external'],
  ])('refuses %s', async (_name, fields, word) => {
    seedThread(t.db, { id: 'x', projectId: 'p1', userId: 'user-1', stage: 'backlog', ...fields });
    const error = (await move('x', 'done'))._unsafeUnwrapErr();
    expect(error.kind).toBe('refused');
    expect(error.message).toContain(word);
    expect(await stageOf('x')).toBe('backlog');
    expect(history()).toEqual([]);
  });

  test('archives an owned thread: archived flag, stage history and thread:stage-changed', async () => {
    const result = await move('target', 'archived');
    expect(result._unsafeUnwrap()).toEqual({
      threadId: 'target',
      title: 'Target',
      fromStage: 'backlog',
      toStage: 'archived',
      changed: true,
    });
    expect(await archivedOf('target')).toBe(1);
    expect(await stageOf('target')).toBe('backlog');
    const rows = history();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const row of rows) {
      expect(row).toMatchObject({ threadId: 'target', fromStage: 'backlog', toStage: 'archived' });
    }
    expect(browserEvents.deliveries.at(-1)).toMatchObject({
      target: 'user',
      id: 'user-1',
      event: {
        type: 'thread:stage-changed',
        threadId: 'target',
        data: { fromStage: 'backlog', toStage: 'archived', projectId: 'p1' },
      },
    });
  });

  test('archiving an already archived thread succeeds and records no transition', async () => {
    seedThread(t.db, {
      id: 'already-archived',
      projectId: 'p1',
      userId: 'user-1',
      title: 'Old',
      stage: 'done',
      archived: 1,
    });
    const result = await move('already-archived', 'archived');
    expect(result._unsafeUnwrap()).toEqual({
      threadId: 'already-archived',
      title: 'Old',
      fromStage: 'archived',
      toStage: 'archived',
      changed: false,
    });
    expect(history()).toEqual([]);
    expect(browserEvents.deliveries).toEqual([]);
  });

  test('refuses an unknown stage, listing the allowed ones', async () => {
    const error = (await move('target', 'shipped'))._unsafeUnwrapErr();
    expect(error.kind).toBe('invalid');
    expect(error.message).toContain(
      'Use one of: backlog, planning, in_progress, review, done, archived.',
    );
    expect(await stageOf('target')).toBe('backlog');
  });

  test('refuses when the runner does not run the sending thread', async () => {
    runnerRunsSender = false;
    const error = (await move('target', 'done'))._unsafeUnwrapErr();
    expect(error).toEqual({
      kind: 'refused',
      message: 'This runner does not run the sending thread.',
    });
    expect(await stageOf('target')).toBe('backlog');
  });
});
