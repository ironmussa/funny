/**
 * The server's request to remove a thread's workspace (track-funny-actions,
 * design D8) against the REAL runner resolution: it reaches only the owner's
 * runner for the thread; when that runner is offline the server records a
 * failed cleanup naming the directory and asks no other runner; when the
 * runner answered, the runner recorded it and the server records nothing.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';
process.env.BETTER_AUTH_SECRET = 'test-auth-secret';

const { RunnerGrpcSessionRegistry } = await import('../../services/grpc/session-registry.js');
const { resetRunnerScopeCache } = await import('../../services/runner-scope.js');
const { requestScratchCleanup, requestThreadWorkspaceCleanup } =
  await import('../../services/thread-workspace-cleanup.js');
const { FakeRunnerRequestPort } = await import('../helpers/runner-port-fakes.js');
const { createTestDb, seedProject, seedRunner, seedRunnerProjectAssignment, seedThread } =
  await import('../helpers/test-db.js');
const { repos } = await import('../../db/repos.js');
const { createThreadsPort } = await import('../../trpc/ports/threads.js');
const { threads } = await import('../../db/schema.js');
const { eq } = await import('drizzle-orm');

let testDb: ReturnType<typeof createTestDb>;
let presence: InstanceType<typeof RunnerGrpcSessionRegistry>;
let requests: InstanceType<typeof FakeRunnerRequestPort>;

function runner(id: string, userId: string, online = true) {
  seedRunner(testDb.db, {
    id,
    userId,
    token: `tok-${id}`,
    hostname: id,
    httpUrl: null,
    role: 'general',
    status: online ? 'online' : 'offline',
  });
  seedRunnerProjectAssignment(testDb.db, { runnerId: id, projectId: 'p1' });
  if (online) {
    presence.activate(id, { invalidate: () => {} }, userId);
    requests.available.add(id);
  }
}

const ports = () => ({ requests, presence });

const THREAD = {
  id: 't1',
  projectId: 'p1',
  worktreePath: '/srv/wt/feature',
  branch: 'feature',
};

beforeEach(async () => {
  presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  requests = new FakeRunnerRequestPort();
  resetRunnerScopeCache();
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/srv/p1' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice', mode: 'worktree' });
});

describe('requestThreadWorkspaceCleanup', () => {
  test("sends the server row's path and branch to the owner's runner only", async () => {
    runner('r-bob', 'bob');
    runner('r-alice', 'alice');

    const result = await requestThreadWorkspaceCleanup(ports(), {
      userId: 'alice',
      thread: THREAD,
      deleteBranch: true,
      reason: 'thread-archived',
    });

    expect(result.isOk()).toBe(true);
    expect(requests.requests.map((r) => r.runnerId)).toEqual(['r-alice']);
    expect(requests.requests[0]!.request).toMatchObject({
      method: 'DELETE',
      path: '/api/worktrees',
    });
    expect(JSON.parse(String(requests.requests[0]!.request.body))).toEqual({
      projectId: 'p1',
      worktreePath: '/srv/wt/feature',
      branchName: 'feature',
      deleteBranch: true,
      reason: 'thread-archived',
      threadId: 't1',
    });
    expect(await repos.activities().listByUser('alice')).toHaveLength(0);
  });

  test('runner offline: a failed server cleanup names the directory, no other runner is asked', async () => {
    runner('r-alice', 'alice', false);
    runner('r-bob', 'bob');

    const result = await requestThreadWorkspaceCleanup(ports(), {
      userId: 'alice',
      thread: THREAD,
      deleteBranch: false,
      reason: 'thread-deleted',
    });

    expect(result.isErr()).toBe(true);
    expect(requests.requests).toEqual([]);
    const [activity] = await repos.activities().listByUser('alice');
    expect(activity).toMatchObject({
      kind: 'workspace.cleanup',
      status: 'failed',
      runnerId: null,
      origin: 'implicit',
      threadId: 't1',
      input: { reason: 'thread-deleted', branch: 'feature', deleteBranch: false },
    });
    expect(activity?.error).toContain('/srv/wt/feature');
  });

  test('the runner answered an error: it recorded the cleanup, the server records nothing', async () => {
    runner('r-alice', 'alice');
    requests.response = {
      status: 400,
      headers: {},
      body: JSON.stringify({ error: 'not a worktree of this project', activityRecorded: true }),
      bodyEncoding: 'utf8',
    };

    const result = await requestThreadWorkspaceCleanup(ports(), {
      userId: 'alice',
      thread: THREAD,
      deleteBranch: true,
      reason: 'thread-archived',
    });

    expect(result.isErr() && result.error).toContain('not a worktree');
    expect(await repos.activities().listByUser('alice')).toHaveLength(0);
  });
});

describe('a runner that refused before the cleanup ran', () => {
  test('the server records the failed cleanup itself', async () => {
    runner('r-alice', 'alice');
    requests.response = {
      status: 404,
      headers: {},
      body: JSON.stringify({ error: 'Project not found' }),
      bodyEncoding: 'utf8',
    };
    const result = await requestThreadWorkspaceCleanup(ports(), {
      userId: 'alice',
      thread: THREAD,
      deleteBranch: true,
      reason: 'thread-archived',
    });
    expect(result.isErr()).toBe(true);
    const [activity] = await repos.activities().listByUser('alice');
    expect(activity).toMatchObject({ kind: 'workspace.cleanup', status: 'failed', runnerId: null });
  });
});

describe('requestScratchCleanup', () => {
  test("sends the scratch route to the owner's runner", async () => {
    runner('r-alice', 'alice');
    const result = await requestScratchCleanup(ports(), { userId: 'alice', threadId: 's1' });
    expect(result.isOk()).toBe(true);
    expect(requests.requests[0]!.request).toMatchObject({
      method: 'DELETE',
      path: '/api/threads/s1/scratch',
    });
  });
});

describe('archive and Done remove the worktree through the safe cleanup (issue #594)', () => {
  function worktreeThread(id: string, extra: Record<string, unknown> = {}) {
    seedThread(testDb.db, {
      id,
      projectId: 'p1',
      userId: 'alice',
      status: 'completed',
      mode: 'worktree',
      branch: `feature-${id}`,
      worktreePath: `/srv/wt/${id}`,
      ...extra,
    });
  }

  /** The runner's answer to `POST /api/worktrees/auto-cleanup`. */
  function runnerAnswers(answer: {
    removed?: Array<{ path: string; threadId: string; branchDeleted: boolean }>;
    kept?: Array<{ path: string; threadId: string; reason: string; detail?: string }>;
  }) {
    requests.response = {
      status: 200,
      headers: {},
      body: JSON.stringify({
        removed: (answer.removed ?? []).map((r) => ({ ...r, triggers: ['thread-archived'] })),
        kept: answer.kept ?? [],
        orphaned: [],
      }),
      bodyEncoding: 'utf8',
    };
  }

  function removes(id: string) {
    runnerAnswers({ removed: [{ path: `/srv/wt/${id}`, threadId: id, branchDeleted: true }] });
  }

  async function setPolicy(fields: Record<string, unknown>) {
    const store = await import('../../services/storage-cleanup/store.js');
    const { DEFAULT_WORKTREE_CLEANUP_POLICY } = await import('@funny/shared/worktree-cleanup');
    await store.savePolicy('alice', { ...DEFAULT_WORKTREE_CLEANUP_POLICY, ...fields } as never);
  }

  const cleanupPosts = () =>
    requests.requests.filter((r) => r.request.path === '/api/worktrees/auto-cleanup');

  async function rowOf(id: string) {
    const [row] = await testDb.db.select().from(threads).where(eq(threads.id, id));
    return row!;
  }

  /** Applies a PATCH through the port; `between` runs before the background cleanup. */
  async function patch(id: string, data: Record<string, unknown>, between?: () => Promise<void>) {
    const tasks: Array<() => Promise<void>> = [];
    const events: Array<Record<string, unknown>> = [];
    const port = createThreadsPort(
      { toUser: (_u: string, e: Record<string, unknown>) => events.push(e) } as never,
      { runnerPorts: ports(), background: (task) => tasks.push(task) },
    );
    const row = await rowOf(id);
    const thread = { ...row, archived: !!row.archived } as never;
    const answer = await port.update('alice', thread, data as never);
    if (between) await between();
    for (const task of tasks) await task();
    return { answer, after: await rowOf(id), events };
  }

  test('archive (default on): asks the runner with keepLocalChanges, then the row forgets the worktree', async () => {
    runner('r-alice', 'alice');
    worktreeThread('w1');
    removes('w1');

    const { answer, after, events } = await patch('w1', { archived: true });

    expect(answer.isOk()).toBe(true);
    expect(cleanupPosts()).toHaveLength(1);
    expect(JSON.parse(String(cleanupPosts()[0]!.request.body))).toMatchObject({
      projectId: 'p1',
      candidates: [
        {
          threadId: 'w1',
          worktreePath: '/srv/wt/w1',
          branch: 'feature-w1',
          triggers: ['thread-archived'],
          keepLocalChanges: 'uncommitted',
          deleteBranch: true,
        },
      ],
    });
    expect(after).toMatchObject({ archived: 1, worktreePath: null, branch: null });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'thread:updated', threadId: 'w1' }),
    );
  });

  test('archive with the option off keeps the worktree and branch', async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnArchive: false });
    worktreeThread('k1');
    removes('k1');

    const { after } = await patch('k1', { archived: true });

    expect(cleanupPosts()).toEqual([]);
    expect(after).toMatchObject({ archived: 1, worktreePath: '/srv/wt/k1', branch: 'feature-k1' });
  });

  test('Done with the option off (default) removes nothing', async () => {
    runner('r-alice', 'alice');
    worktreeThread('d0', { stage: 'review' });
    removes('d0');
    const { after } = await patch('d0', { stage: 'done' });
    expect(cleanupPosts()).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/d0');
  });

  test('Done with the option on removes the worktree (PATCH)', async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnDone: true });
    worktreeThread('d1', { stage: 'review' });
    removes('d1');

    const { after } = await patch('d1', { stage: 'done' });

    expect(JSON.parse(String(cleanupPosts()[0]!.request.body)).candidates[0].triggers).toEqual([
      'thread-done',
    ]);
    expect(after).toMatchObject({ stage: 'done', worktreePath: null, branch: null });
  });

  test('Done with the option on removes the worktree (setStage)', async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnDone: true });
    worktreeThread('d2', { stage: 'review' });
    removes('d2');
    const tasks: Array<() => Promise<void>> = [];
    const port = createThreadsPort(undefined, {
      runnerPorts: ports(),
      background: (task) => tasks.push(task),
    });
    const row = await rowOf('d2');
    await port.setStage('alice', { ...row, archived: false } as never, 'done');
    for (const task of tasks) await task();
    expect(cleanupPosts()).toHaveLength(1);
    expect(await rowOf('d2')).toMatchObject({ worktreePath: null, branch: null });
  });

  test("an agent's move to Done asks for the branch only when it is merged or empty", async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnDone: true });
    worktreeThread('d3', { stage: 'review' });
    removes('d3');
    const tasks: Array<() => Promise<void>> = [];
    const port = createThreadsPort(undefined, {
      runnerPorts: ports(),
      keepUnmergedBranch: true,
      background: (task) => tasks.push(task),
    });
    await port.setStage('alice', { ...(await rowOf('d3')), archived: false } as never, 'done');
    for (const task of tasks) await task();
    expect(JSON.parse(String(cleanupPosts()[0]!.request.body)).candidates[0]).toMatchObject({
      deleteBranch: false,
      conditional: ['no-commits', 'merged-pr'],
    });
  });

  test('a worktree with local changes is kept, recorded on the thread', async () => {
    runner('r-alice', 'alice');
    worktreeThread('c1');
    runnerAnswers({
      kept: [
        { path: '/srv/wt/c1', threadId: 'c1', reason: 'local-changes', detail: '2 local changes' },
      ],
    });

    const { after } = await patch('c1', { archived: true });

    expect(after).toMatchObject({ archived: 1, worktreePath: '/srv/wt/c1', branch: 'feature-c1' });
    const [activity] = await repos.activities().listByUser('alice');
    expect(activity).toMatchObject({
      kind: 'workspace.cleanup',
      threadId: 'c1',
      status: 'failed',
      input: { reason: 'thread-archived' },
    });
    expect(activity?.error).toContain('2 local changes');
  });

  test('a project custom rule decides keepLocalChanges; a project set to off keeps it', async () => {
    runner('r-alice', 'alice');
    const store = await import('../../services/storage-cleanup/store.js');
    await store.saveProjectOverride('p1', {
      mode: 'custom',
      rules: {
        inactiveDays: null,
        settledDays: null,
        mergedPrs: false,
        settledWithoutCommits: false,
        keepLocalChanges: 'edited-tracked',
      },
    });
    worktreeThread('p1t');
    removes('p1t');
    await patch('p1t', { archived: true });
    expect(JSON.parse(String(cleanupPosts()[0]!.request.body)).candidates[0].keepLocalChanges).toBe(
      'edited-tracked',
    );

    await store.saveProjectOverride('p1', { mode: 'off' });
    worktreeThread('p1o');
    const { after } = await patch('p1o', { archived: true });
    expect(cleanupPosts()).toHaveLength(1);
    expect(after.worktreePath).toBe('/srv/wt/p1o');
  });

  test('a worktree another thread still uses is kept', async () => {
    runner('r-alice', 'alice');
    worktreeThread('s1');
    worktreeThread('s2', { worktreePath: '/srv/wt/s1', status: 'idle' });
    removes('s1');
    const { after } = await patch('s1', { archived: true });
    expect(cleanupPosts()).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/s1');
  });

  test('a thread unarchived before the cleanup ran keeps its worktree', async () => {
    runner('r-alice', 'alice');
    worktreeThread('u1');
    removes('u1');
    const { after } = await patch('u1', { archived: true }, async () => {
      await testDb.db.update(threads).set({ archived: 0 }).where(eq(threads.id, 'u1'));
    });
    expect(cleanupPosts()).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/u1');
  });

  test('a thread moved out of Done before the cleanup ran keeps its worktree', async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnDone: true });
    worktreeThread('m1', { stage: 'review' });
    removes('m1');
    const { after } = await patch('m1', { stage: 'done' }, async () => {
      await testDb.db.update(threads).set({ stage: 'review' }).where(eq(threads.id, 'm1'));
    });
    expect(cleanupPosts()).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/m1');
  });

  test('a local thread is archived without any request', async () => {
    runner('r-alice', 'alice');
    seedThread(testDb.db, { id: 'l1', projectId: 'p1', userId: 'alice', status: 'completed' });
    const { after } = await patch('l1', { archived: true });
    expect(after.archived).toBe(1);
    expect(requests.requests).toEqual([]);
  });

  test('a thread with a running background job keeps its worktree', async () => {
    runner('r-alice', 'alice');
    worktreeThread('j1');
    removes('j1');
    const { jobs } = await import('../../db/schema.js');
    const now = new Date().toISOString();
    await testDb.db.insert(jobs).values({
      id: 'job-1',
      threadId: 'j1',
      userId: 'alice',
      command: 'bun run dev',
      logPath: '/tmp/job-1.log',
      exitPath: '/tmp/job-1.exit',
      status: 'running',
      startedAt: now,
      updatedAt: now,
    });
    const { after } = await patch('j1', { archived: true });
    expect(cleanupPosts()).toEqual([]);
    expect(after).toMatchObject({ worktreePath: '/srv/wt/j1', branch: 'feature-j1' });
  });

  test('a thread with a pending watcher keeps its worktree', async () => {
    runner('r-alice', 'alice');
    await setPolicy({ removeOnDone: true });
    worktreeThread('wa1', { stage: 'review' });
    removes('wa1');
    const { watchers } = await import('../../db/schema.js');
    const now = new Date().toISOString();
    await testDb.db.insert(watchers).values({
      id: 'watch-1',
      threadId: 'wa1',
      userId: 'alice',
      key: 'k',
      label: 'wait for CI',
      nextWakeAt: Date.now() + 60_000,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    const { after } = await patch('wa1', { stage: 'done' });
    expect(cleanupPosts()).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/wa1');
  });

  test('a running thread keeps its worktree', async () => {
    runner('r-alice', 'alice');
    worktreeThread('r1', { status: 'running' });
    const { after } = await patch('r1', { archived: true });
    expect(requests.requests).toEqual([]);
    expect(after.worktreePath).toBe('/srv/wt/r1');
  });

  test('runner offline: archived anyway, the worktree stays and the failure is recorded', async () => {
    runner('r-alice', 'alice', false);
    worktreeThread('o1');
    const { answer, after } = await patch('o1', { archived: true });
    expect(answer.isOk()).toBe(true);
    expect(after).toMatchObject({ archived: 1, worktreePath: '/srv/wt/o1' });
    const [activity] = await repos.activities().listByUser('alice');
    expect(activity?.status).toBe('failed');
    expect(activity?.error).toContain('/srv/wt/o1');
  });
});
