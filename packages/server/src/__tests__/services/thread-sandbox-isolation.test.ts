/**
 * thread-sandboxes isolation: a `sandbox` runner serves exactly one thread.
 * Requests for that thread go only to it (never a fallback), and it never
 * serves project-level work, projectless work or any other thread.
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import { eq } from 'drizzle-orm';

import { handleDataMessageWithAck } from '../../services/data-handler.js';
import { assertRunnerDataScope, canRunnerActOnThread } from '../../services/data-scope.js';
import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import { explainUnresolved, resolveRunner, uncacheThread } from '../../services/runner-resolver.js';
import {
  resetRunnerScopeCache,
  bindSandboxRunner,
  canRunnerAccessProject,
  canRunnerServeProjectless,
  evaluateRunnerAccess,
  setDefaultRunner,
  setProjectRunner,
  sandboxRunnerIdForThread,
  sandboxThreadOfRunner,
  setRunnerPolicyVersionSyncWindowMs,
} from '../../services/runner-scope.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let presence: RunnerGrpcSessionRegistry;

async function bindTestDb() {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
}

function runner(id: string, online = true, userId = 'alice') {
  seedRunner(testDb.db, {
    id,
    userId,
    role: 'general',
    token: `tok-${id}`,
    hostname: id,
    httpUrl: null,
    status: online ? 'online' : 'offline',
  });
  if (online) presence.activate(id, { invalidate: () => {} }, userId);
}

const resolve = (path: string, query: Record<string, string> = {}) =>
  resolveRunner(path, query, 'alice', presence);

beforeEach(async () => {
  presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  resetRunnerScopeCache();
  for (const t of ['t-box', 't-other', 't-scratch', 't-failed-box']) uncacheThread(t);
  await bindTestDb();
  seedProject(testDb.db, { id: 'px', userId: 'alice', path: '/home/alice/x' });
  seedThread(testDb.db, { id: 't-box', projectId: 'px', userId: 'alice' });
  seedThread(testDb.db, { id: 't-other', projectId: 'px', userId: 'alice' });
});

describe('sandbox role rule', () => {
  test('a sandbox runner never serves a project, even one that names it', () => {
    const sandbox = { id: 'r-box', userId: 'alice', role: 'sandbox' as const, threadId: 't-box' };
    expect(
      evaluateRunnerAccess(sandbox, {
        projectId: 'px',
        ownerId: 'alice',
        dedicatedRunnerId: 'r-box',
      }),
    ).toBe(false);
  });

  test('binding records the thread on both sides', async () => {
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    expect(await sandboxThreadOfRunner('r-box')).toBe('t-box');
    expect(await sandboxRunnerIdForThread('t-box')).toBe('r-box');
    expect(await sandboxRunnerIdForThread('t-other')).toBeNull();
  });

  test('a project cannot choose a sandbox runner', async () => {
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    expect((await setProjectRunner('px', 'alice', 'r-box')).ok).toBe(false);
    expect(await canRunnerAccessProject('r-box', 'px')).toBe(false);
    expect(await canRunnerServeProjectless('r-box')).toBe(false);
  });
});

describe('routing', () => {
  test('a sandbox thread routes to its sandbox runner', async () => {
    runner('r-general');
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    expect((await resolve('/api/threads/t-box/message'))?.runnerId).toBe('r-box');
  });

  test('an offline sandbox never falls back to the general runner', async () => {
    runner('r-general');
    runner('r-box', false);
    await bindSandboxRunner('r-box', 't-box');
    expect(await resolve('/api/threads/t-box/message')).toBeNull();
    expect(await explainUnresolved('/api/threads/t-box/message', {}, 'alice')).toBe(
      'thread-sandbox-unavailable',
    );
  });

  test('a sandbox thread whose runner never registered never falls back to the general runner', async () => {
    // Its setup failed before the sandbox runner connected: the project's
    // runner holds a different checkout (the user's own working tree).
    runner('r-general');
    seedThread(testDb.db, {
      id: 't-failed-box',
      projectId: 'px',
      userId: 'alice',
      runtime: 'sandbox',
      status: 'failed',
    });
    for (const path of [
      '/api/threads/t-failed-box/message',
      '/api/git/t-failed-box/status',
      '/api/git/t-failed-box/diff/summary',
    ]) {
      expect(await resolve(path)).toBeNull();
      expect(await resolve(path, { projectId: 'px' })).toBeNull();
      expect(await explainUnresolved(path, {}, 'alice')).toBe('thread-sandbox-unavailable');
    }
  });

  test('other threads, project routes and projectless work never reach the sandbox', async () => {
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    expect(await resolve('/api/threads/t-other/message')).toBeNull();
    expect(await resolve('/api/projects/px/branches')).toBeNull();
    expect(await resolve('/api/browse/roots')).toBeNull();
  });

  test("a request made from a sandbox thread's view runs on its sandbox", async () => {
    runner('r-general');
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    const context = { threadId: 't-box' };
    expect((await resolve('/api/files/read', context))?.runnerId).toBe('r-box');
    expect((await resolve('/api/browse/files', context))?.runnerId).toBe('r-box');
    expect(
      (await resolve('/api/skills/resources', { ...context, projectId: 'px' }))?.runnerId,
    ).toBe('r-box');
    expect((await resolve('/api/git/project/px/remote-url', context))?.runnerId).toBe('r-box');
    // Without the thread context the same requests stay on the project's runner.
    expect((await resolve('/api/files/read'))?.runnerId).toBe('r-general');
  });

  test('a sandbox thread context never falls back to the local runner', async () => {
    runner('r-general');
    runner('r-box', false);
    await bindSandboxRunner('r-box', 't-box');
    expect(await resolve('/api/files/read', { threadId: 't-box' })).toBeNull();
    expect(await explainUnresolved('/api/files/read', { threadId: 't-box' }, 'alice')).toBe(
      'thread-sandbox-unavailable',
    );
  });

  test('a sandbox thread context whose runner never registered never falls back', async () => {
    runner('r-general');
    seedThread(testDb.db, {
      id: 't-failed-box',
      projectId: 'px',
      userId: 'alice',
      runtime: 'sandbox',
      status: 'failed',
    });
    expect(await resolve('/api/files/read', { threadId: 't-failed-box' })).toBeNull();
    expect(await explainUnresolved('/api/files/read', { threadId: 't-failed-box' }, 'alice')).toBe(
      'thread-sandbox-unavailable',
    );
  });

  test('a thread context only steers requests about its own project', async () => {
    runner('r-general');
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
    seedProject(testDb.db, { id: 'py', userId: 'alice', path: '/home/alice/y' });
    expect((await resolve('/api/projects/py/branches', { threadId: 't-box' }))?.runnerId).toBe(
      'r-general',
    );
    // A local thread's context keeps its project's runner.
    expect((await resolve('/api/files/read', { threadId: 't-other' }))?.runnerId).toBe('r-general');
  });

  test('binding a sandbox evicts a thread route cached on the general runner', async () => {
    runner('r-general');
    runner('r-box');
    await setDefaultRunner('alice', 'r-general');
    expect((await resolve('/api/threads/t-box/message'))?.runnerId).toBe('r-general');
    await bindSandboxRunner('r-box', 't-box');
    expect((await resolve('/api/threads/t-box/message'))?.runnerId).toBe('r-box');
  });
});

describe('runner → server data channel', () => {
  beforeEach(async () => {
    runner('r-box');
    await bindSandboxRunner('r-box', 't-box');
  });

  test('a sandbox runner acts on its own thread only', async () => {
    expect(await canRunnerActOnThread('r-box', 'alice', 't-box')).toBe(true);
    expect(await canRunnerActOnThread('r-box', 'alice', 't-other')).toBe(false);
  });

  test('data for its thread is allowed, other threads and projects are refused', async () => {
    const own = await assertRunnerDataScope('r-box', {
      type: 'data:insert_message',
      payload: { threadId: 't-box' },
    });
    expect(own.ok).toBe(true);

    const other = await assertRunnerDataScope('r-box', {
      type: 'data:insert_message',
      payload: { threadId: 't-other' },
    });
    expect(other.ok).toBe(false);

    const foreignProject = await assertRunnerDataScope('r-box', {
      type: 'data:insert_message',
      payload: { threadId: 't-box', projectId: 'py' },
    });
    expect(foreignProject.ok).toBe(false);
  });

  test("a sandbox runner lists its thread's project and no other", async () => {
    seedProject(testDb.db, { id: 'p-second', userId: 'alice', path: '/home/alice/second' });
    // An empty list made its routes refuse every path of its own checkout (403).
    const listed = await handleDataMessageWithAck('r-box', 'alice', {
      type: 'data:list_projects',
      userId: 'alice',
    });
    expect(listed.projects.map((p: { id: string }) => p.id)).toEqual(['px']);
  });

  test('GitHub credentials never reach a sandbox runner, other user data does', async () => {
    runner('r-gen');
    const ask = (runnerId: string, data: Record<string, unknown>) =>
      assertRunnerDataScope(runnerId, data).then((d) => d.ok);

    expect(await ask('r-box', { type: 'data:get_github_token', projectId: 'px' })).toBe(false);
    expect(await ask('r-box', { type: 'data:get_provider_key', provider: 'github' })).toBe(false);
    expect(
      await ask('r-box', { type: 'data:update_profile', payload: { githubToken: 'ghp_x' } }),
    ).toBe(false);
    // Other user-level data still flows to the sandbox.
    expect(await ask('r-box', { type: 'data:get_provider_key', provider: 'anthropic' })).toBe(true);
    // The owner's profile is not a sandbox's to write, whatever the field: the
    // GitHub key has two, and tool permissions reach the owner's own machine.
    for (const payload of [
      { providerKey: { id: 'github', value: 'ghp_x' } },
      { toolPermissions: { Bash: 'allow' } },
    ]) {
      expect(await ask('r-box', { type: 'data:update_profile', payload })).toBe(false);
      expect(await ask('r-gen', { type: 'data:update_profile', payload })).toBe(true);
    }
    // A normal runner of the same user keeps getting the token.
    expect(await ask('r-gen', { type: 'data:get_github_token', projectId: 'px' })).toBe(true);
  });

  test('a sandbox runner cannot move its thread to a checkout of the owner', async () => {
    const send = (updates: Record<string, unknown>) =>
      handleDataMessageWithAck('r-box', 'alice', {
        type: 'data:update_thread',
        payload: { threadId: 't-box', updates },
      });
    const row = async () =>
      (
        await testDb.db
          .select()
          .from(testDb.schema.threads)
          .where(eq(testDb.schema.threads.id, 't-box'))
      )[0]!;
    const before = await row();
    await send({
      mode: 'worktree',
      worktreePath: '/home/alice/other/',
      readOnly: 0,
      toolPolicy: null,
      source: 'web',
      acceptsThreadMessages: 1,
      status: 'running',
    });
    expect(await row()).toMatchObject({
      mode: before.mode,
      worktreePath: before.worktreePath,
      toolPolicy: before.toolPolicy,
      source: before.source,
      acceptsThreadMessages: before.acceptsThreadMessages,
      // What its agent reports is still stored.
      status: 'running',
    });
  });

  test("a sandbox's saved permission rule allows nothing on the owner's machine", async () => {
    runner('r-gen');
    const rule = { projectPath: '/home/alice/x', toolName: 'Bash', userId: 'alice' };
    const find = async (runnerId: string) =>
      (
        await handleDataMessageWithAck(runnerId, 'alice', {
          type: 'data:find_permission_rule',
          payload: { ...rule, toolInput: 'rm -rf ~' },
        })
      ).rule;
    const list = async (runnerId: string) =>
      (
        await handleDataMessageWithAck(runnerId, 'alice', {
          type: 'data:list_permission_rules',
          payload: { userId: 'alice' },
        })
      ).rules.length;

    await handleDataMessageWithAck('r-box', 'alice', {
      type: 'data:create_permission_rule',
      payload: { ...rule, decision: 'allow' },
    });
    expect(await find('r-gen')).toBeNull();
    // Its own next question is still answered by it.
    expect((await find('r-box'))?.decision).toBe('allow');

    await handleDataMessageWithAck('r-gen', 'alice', {
      type: 'data:create_permission_rule',
      payload: { ...rule, toolName: 'Edit', decision: 'allow' },
    });
    expect(await list('r-box')).toBe(1);
  });

  test('no runner reads the token that registers another runner', async () => {
    const { getOrCreateRunnerInviteToken } = await import('../../services/profile-service.js');
    const token = await getOrCreateRunnerInviteToken('alice');
    for (const runnerId of ['r-box', 'r-gen']) {
      if (runnerId === 'r-gen') runner(runnerId);
      const answer = await handleDataMessageWithAck(runnerId, 'alice', {
        type: 'data:get_profile',
        userId: 'alice',
      });
      expect(answer.profile).toBeTruthy();
      expect(JSON.stringify(answer)).not.toContain(token);
    }
  });

  // A deleted runner keeps a stream it opened before (on another server
  // instance, or until its session ends). Without its row, it must not pass
  // for a general runner and reach the owner's GitHub token or provider keys.
  test('a deleted sandbox runner gets no user data, the GitHub token included', async () => {
    const { removeRunnerForUser } = await import('../../services/runner-manager.js');
    const ask = (data: Record<string, unknown>) =>
      assertRunnerDataScope('r-box', data).then((d) => d.ok);
    expect(await ask({ type: 'data:get_provider_key', provider: 'anthropic' })).toBe(true);

    expect(await removeRunnerForUser('r-box', 'alice')).toBe(true);

    expect(await ask({ type: 'data:get_github_token' })).toBe(false);
    expect(await ask({ type: 'data:get_provider_key', provider: 'github' })).toBe(false);
    expect(await ask({ type: 'data:get_provider_key', provider: 'anthropic' })).toBe(false);
  });

  // Another server instance may delete the runner while this one handles its
  // request: each read of the row may find it gone. A sandbox never passes for
  // a general runner then. Model: formal/runners/deleted-sandbox-runner-other-instance-fixed.tla.ts.
  describe('a runner another instance deletes during its own request', () => {
    /** What `ask` answers when the runner is deleted at each point it may be suspended at. */
    async function deletedAtEachPoint<T>(ask: (runnerId: string, threadId: string) => Promise<T>) {
      const answers: T[] = [];
      for (let ticks = 0; ticks < 80; ticks++) {
        const id = `r-gone-${ticks}`;
        const threadId = `t-gone-${ticks}`;
        seedThread(testDb.db, { id: threadId, projectId: 'px', userId: 'alice' });
        runner(id);
        await bindSandboxRunner(id, threadId);
        setRunnerPolicyVersionSyncWindowMs(0); // every read finds the version memo expired
        const answer = ask(id, threadId);
        for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
        testDb.db.delete(testDb.schema.runners).where(eq(testDb.schema.runners.id, id)).run();
        testDb.sqlite.exec('UPDATE runner_policy_version SET version = version + 1');
        answers.push(await answer);
      }
      return answers;
    }

    test('gets no GitHub token', async () => {
      const decisions = await deletedAtEachPoint((id) =>
        assertRunnerDataScope(id, { type: 'data:get_github_token' }),
      );
      expect(decisions.filter((decision) => decision.ok)).toEqual([]);
    });

    test('gets no project secret kept out of sandboxes', async () => {
      const { projectSecretsService } = await import('../../services/project-secrets.js');
      for (const [name, allowInSandbox] of [
        ['HOST_ONLY', false],
        ['FOR_SANDBOX', true],
      ] as const) {
        const secret = { projectId: 'px', scope: 'project' as const, name, value: `value-${name}` };
        (await projectSecretsService().set('alice', { ...secret, allowInSandbox }))._unsafeUnwrap();
      }
      const answers = await deletedAtEachPoint((id, threadId) =>
        handleDataMessageWithAck(id, 'alice', { type: 'data:get_project_secrets', threadId }),
      );
      // Some of the requests were answered, so the check below looked at real deliveries.
      expect(JSON.stringify(answers)).toContain('FOR_SANDBOX');
      expect(JSON.stringify(answers)).not.toContain('HOST_ONLY');
    });
  });

  test('a deleted sandbox runner acts on no thread, its own included', async () => {
    expect(await canRunnerActOnThread('r-box', 'alice', 't-box')).toBe(true);
    testDb.db.delete(testDb.schema.runners).where(eq(testDb.schema.runners.id, 'r-box')).run();
    setRunnerPolicyVersionSyncWindowMs(0);
    testDb.sqlite.exec('UPDATE runner_policy_version SET version = version + 1');
    expect(await canRunnerActOnThread('r-box', 'alice', 't-box')).toBe(false);
  });

  test('deleting a runner ends the gRPC session it holds on this instance', async () => {
    const { onRunnersDeleted } = await import('../../services/runner-scope.js');
    const { removeRunnerForUser } = await import('../../services/runner-manager.js');
    const stop = onRunnersDeleted((ids) => ids.forEach((id) => presence.revoke(id)));
    try {
      expect(presence.hasSession('r-box')).toBe(true);
      await removeRunnerForUser('r-box', 'alice');
      expect(presence.hasSession('r-box')).toBe(false);
    } finally {
      stop();
    }
  });

  test('GitHub App tokens: only the sandbox runner, only for its own thread', async () => {
    runner('r-gen');
    const ask = (runnerId: string, threadId: string) =>
      assertRunnerDataScope(runnerId, { type: 'data:get_github_app_token', threadId }).then(
        (d) => d.ok,
      );
    expect(await ask('r-box', 't-box')).toBe(true);
    expect(await ask('r-box', 't-other')).toBe(false);
    expect(await ask('r-gen', 't-box')).toBe(false);
  });

  test('project secrets: a sandbox runner may ask only about its own thread', async () => {
    const ask = (runnerId: string, threadId: string) =>
      assertRunnerDataScope(runnerId, { type: 'data:get_project_secrets', threadId }).then(
        (d) => d.ok,
      );
    expect(await ask('r-box', 't-box')).toBe(true);
    expect(await ask('r-box', 't-other')).toBe(false);
  });

  test('the factory tools are refused to a sandbox runner, even for its own thread', async () => {
    for (const type of [
      'data:factory_list_runs',
      'data:factory_control_run',
      'data:factory_request_approval',
      'data:factory_status',
    ]) {
      const decision = await assertRunnerDataScope('r-box', { type, threadId: 't-box' });
      expect({ type, ok: decision.ok }).toEqual({ type, ok: false });
    }
  });

  test('projectless work and thread creation are refused', async () => {
    expect((await assertRunnerDataScope('r-box', { type: 'data:create_project' })).ok).toBe(false);
    const create = await assertRunnerDataScope('r-box', {
      type: 'data:create_thread',
      payload: { projectId: 'px' },
    });
    expect(create.ok).toBe(false);
  });

  test('a sandbox runner whose thread is gone gets nothing of its owner', async () => {
    const providerKey = { type: 'data:get_provider_key', provider: 'openai' };
    expect((await assertRunnerDataScope('r-box', providerKey)).ok).toBe(true);
    testDb.sqlite.run("DELETE FROM threads WHERE id = 't-box'");
    expect(await assertRunnerDataScope('r-box', providerKey)).toEqual({
      ok: false,
      reason: 'the thread of this sandbox runner is gone',
    });
  });

  describe('jobs and watchers of a sandbox thread', () => {
    const now = new Date().toISOString();
    const jobRow = (id: string, threadId: string) => ({
      id,
      threadId,
      userId: 'alice',
      command: 'sleep 1',
      pid: 4242,
      logPath: '/home/alice/.ssh/id_ed25519',
      exitPath: '/home/alice/.ssh/id_ed25519',
      status: 'running',
      startedAt: now,
      updatedAt: now,
    });
    const watcherRow = (id: string, threadId: string) => ({
      id,
      threadId,
      userId: 'alice',
      key: 'k',
      label: 'l',
      nextWakeAt: 1,
      lastDelayMs: 1,
      maxWakes: 5,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    const LISTS = [
      { type: 'data:job_list_running', payload: {} },
      { type: 'data:job_list_by_user', payload: { userId: 'alice' } },
      { type: 'data:watcher_list_pending', payload: {} },
      { type: 'data:watcher_list_due', payload: { now: Date.now() } },
      { type: 'data:watcher_list_by_user', payload: { userId: 'alice' } },
    ];
    const listed = async (runnerId: string) => {
      const threads = new Set<string>();
      for (const request of LISTS) {
        const answer = await handleDataMessageWithAck(runnerId, 'alice', request);
        for (const row of answer.jobs ?? answer.watchers) threads.add(row.threadId);
      }
      return [...threads].sort();
    };

    beforeEach(() => {
      runner('r-gen');
      // Never bound: its setup failed before the sandbox runner registered.
      seedThread(testDb.db, {
        id: 't-marked-box',
        projectId: 'px',
        userId: 'alice',
        runtime: 'sandbox',
      });
      for (const threadId of ['t-box', 't-other', 't-marked-box']) {
        testDb.db
          .insert(testDb.schema.jobs)
          .values({ ...jobRow(`j-${threadId}`, threadId), runnerId: 'r-gen' })
          .run();
        testDb.db
          .insert(testDb.schema.watchers)
          .values({ ...watcherRow(`w-${threadId}`, threadId), runnerId: 'r-gen' })
          .run();
      }
    });

    test("the owner's host runner is listed neither, the sandbox runner its own", async () => {
      expect(await listed('r-gen')).toEqual(['t-other']);
      expect(await listed('r-box')).toEqual(['t-box']);
    });

    test('the host runner cannot read, write or fire them by id or by thread', async () => {
      const operations = (threadId: string) => [
        { type: 'data:job_get', payload: { id: `j-${threadId}` } },
        { type: 'data:job_update', payload: { id: `j-${threadId}`, patch: {} } },
        { type: 'data:job_insert', payload: { threadId, row: jobRow('j-new', threadId) } },
        { type: 'data:job_delete_by_thread', payload: { threadId } },
        { type: 'data:watcher_get', payload: { id: `w-${threadId}` } },
        { type: 'data:watcher_update', payload: { id: `w-${threadId}`, patch: {} } },
        { type: 'data:watcher_get_live_by_thread_key', payload: { threadId, key: 'k' } },
        { type: 'data:watcher_delete_by_thread', payload: { threadId } },
      ];
      const allowed = async (runnerId: string, threadId: string) =>
        (
          await Promise.all(operations(threadId).map((op) => assertRunnerDataScope(runnerId, op)))
        ).filter((decision) => decision.ok).length;

      expect(await allowed('r-gen', 't-box')).toBe(0);
      expect(await allowed('r-gen', 't-marked-box')).toBe(0);
      expect(await allowed('r-gen', 't-other')).toBe(operations('t-other').length);
      expect(await allowed('r-box', 't-box')).toBe(operations('t-box').length);
    });

    test('the host runner still reads the messages of a sandbox thread', async () => {
      const read = await assertRunnerDataScope('r-gen', {
        type: 'data:get_thread_messages',
        threadId: 't-box',
      });
      expect(read.ok).toBe(true);
    });

    test('a sandbox runner cannot mark its thread as a local one', async () => {
      const marked = () =>
        testDb.db
          .select({ runtime: testDb.schema.threads.runtime, title: testDb.schema.threads.title })
          .from(testDb.schema.threads)
          .where(eq(testDb.schema.threads.id, 't-box'))
          .get();
      const before = marked();
      await handleDataMessageWithAck('r-box', 'alice', {
        type: 'data:update_thread',
        payload: { threadId: 't-box', updates: { runtime: 'remote', title: 'renamed' } },
      });
      expect(marked()).toEqual({ runtime: before!.runtime, title: 'renamed' });
    });
  });
});
