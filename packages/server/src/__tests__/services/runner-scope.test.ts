/**
 * runner-scope.ts — the project-runner-binding access rule (one
 * runner per project, the user's default runner, revocation).
 */
import { describe, test, expect, beforeEach } from 'bun:test';

import { createProject } from '../../services/project-repository.js';
import { registerRunner, removeRunner } from '../../services/runner-manager.js';
import {
  bindSandboxRunner,
  getProjectRunnerSettings,
  onRunnersDeleted,
  resetRunnerScopeCache,
  resolveProjectGithubToken,
  runnersDeleted,
  serverSideProjectGithubToken,
  setProjectGithubToken,
  canRunnerAccessProject,
  canRunnerServeProjectless,
  evaluateRunnerAccess,
  defaultRunnerOf,
  runnerIdOfProject,
  runnerLostWork,
  setDefaultRunner,
  setProjectRunner,
  type RunnerRole,
  type ProjectRunnerPolicy,
  type RunnerScopeRecord,
} from '../../services/runner-scope.js';
import { createTestDb, seedProject, seedRunner } from '../helpers/test-db.js';

// The keyring is resolved on first use, so this is in place before any secret is saved.
process.env.FUNNY_ENCRYPTION_KEYS = JSON.stringify({ active: 'k1', keys: { k1: 'cd'.repeat(32) } });

let testDb: ReturnType<typeof createTestDb>;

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

function runner(id: string, userId: string, role: RunnerRole = 'general') {
  seedRunner(testDb.db, { id, userId, token: `tok-${id}`, hostname: id, role });
}

beforeEach(async () => {
  resetRunnerScopeCache();
  await bindTestDb();
});

describe('evaluateRunnerAccess (pure rule)', () => {
  const policy = (dedicatedRunnerId: string | null = null): ProjectRunnerPolicy => ({
    projectId: 'p',
    ownerId: 'alice',
    dedicatedRunnerId,
  });
  const r = (id: string, over: Partial<RunnerScopeRecord> = {}): RunnerScopeRecord => ({
    id,
    role: 'general',
    userId: 'alice',
    ...over,
  });

  test('only the runner of the project serves it, the default one included', () => {
    expect(evaluateRunnerAccess(r('rx'), policy('rx'))).toBe(true);
    expect(evaluateRunnerAccess(r('laptop', { isDefault: true }), policy('rx'))).toBe(false);
  });

  test('a project without a runner is served by the default one only', () => {
    expect(evaluateRunnerAccess(r('laptop', { isDefault: true }), policy())).toBe(true);
    expect(evaluateRunnerAccess(r('rx'), policy())).toBe(false);
  });

  test('a collaborator works on their own default runner', () => {
    const bob = r('bob-laptop', { userId: 'bob', isDefault: true });
    expect(evaluateRunnerAccess(bob, policy('rx'))).toBe(true);
    expect(evaluateRunnerAccess({ ...bob, isDefault: false }, policy('rx'))).toBe(false);
  });
});

describe('runner scope persistence', () => {
  test('a project runs on the runner chosen for it, and on that one only', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    seedProject(testDb.db, { id: 'py', userId: 'alice' });
    for (const id of ['laptop', 'rx', 'ry']) runner(id, 'alice');
    await setDefaultRunner('alice', 'laptop');
    expect(await runnerIdOfProject('px', 'alice')).toBe('laptop');

    expect(await setProjectRunner('px', 'alice', 'rx')).toEqual({
      ok: true,
      revokedRunnerIds: ['laptop'],
    });
    expect(await canRunnerAccessProject('rx', 'px')).toBe(true);
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(false);
    expect(await canRunnerAccessProject('ry', 'px')).toBe(false);
    expect(await canRunnerAccessProject('rx', 'py')).toBe(false);
    expect((await getProjectRunnerSettings('px'))?.dedicatedRunnerId).toBe('rx');

    // Chosen again, nobody loses it.
    expect(await setProjectRunner('px', 'alice', 'rx')).toEqual({ ok: true, revokedRunnerIds: [] });
  });

  test("a runner that does not exist, a sandbox or another user's changes nothing", async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('laptop', 'alice');
    runner('box', 'alice', 'sandbox');
    runner('bob-r', 'bob');
    for (const id of ['missing', 'box', 'bob-r']) {
      expect(await setProjectRunner('px', 'alice', id)).toEqual({
        ok: false,
        revokedRunnerIds: [],
      });
      expect(await setDefaultRunner('alice', id)).toBe(false);
    }
    expect((await setProjectRunner('px', 'bob', 'bob-r')).ok).toBe(false);
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(true);
  });

  test("the only runner is the default; with several, the user's choice is", async () => {
    runner('a', 'alice');
    expect(await defaultRunnerOf('alice')).toBe('a');
    expect(await canRunnerServeProjectless('a')).toBe(true);

    runner('b', 'alice');
    resetRunnerScopeCache();
    expect(await defaultRunnerOf('alice')).toBeNull();
    expect(await canRunnerServeProjectless('a')).toBe(false);
    expect(await canRunnerServeProjectless('missing')).toBe(false);

    expect(await setDefaultRunner('alice', 'b')).toBe(true);
    expect(await defaultRunnerOf('alice')).toBe('b');
    expect(await canRunnerServeProjectless('b')).toBe(true);
    expect(await canRunnerServeProjectless('a')).toBe(false);
  });

  test('a runner of the older dedicated role is the default only when chosen as such', async () => {
    runner('d', 'alice', 'dedicated');
    expect(await defaultRunnerOf('alice')).toBeNull();
    expect(await setDefaultRunner('alice', 'd')).toBe(true);
    expect(await defaultRunnerOf('alice')).toBe('d');
  });

  test('a new default leaves the projects that have a runner, and takes the others', async () => {
    for (const id of ['kept', 'removed', 'none']) seedProject(testDb.db, { id, userId: 'alice' });
    for (const id of ['a', 'b', 'gone']) runner(id, 'alice');
    await setProjectRunner('kept', 'alice', 'b');
    await setProjectRunner('removed', 'alice', 'gone');
    await removeRunner('gone');
    expect((await getProjectRunnerSettings('removed'))?.dedicatedRunnerId).toBeNull();
    expect(await canRunnerAccessProject('a', 'removed')).toBe(false);

    await setDefaultRunner('alice', 'a');
    expect(await runnerIdOfProject('kept', 'alice')).toBe('b');
    expect(await runnerIdOfProject('removed', 'alice')).toBe('a');
    expect(await runnerIdOfProject('none', 'alice')).toBe('a');
  });

  test('the first runner linked stays the default when a second is linked', async () => {
    const link = (hostname: string) =>
      registerRunner({ name: hostname, hostname, os: 'linux' }, 'alice');
    const first = await link('home');
    await link('dev');
    expect(await defaultRunnerOf('alice')).toBe(first.runnerId);
  });

  test("a new project gets its owner's default runner", async () => {
    runner('home', 'alice');
    runner('dev', 'alice');
    await setDefaultRunner('alice', 'home');
    const created = await createProject('New', '/home/alice/new', 'alice', null, true);
    const project = created._unsafeUnwrap();
    expect(await runnerIdOfProject(project.id, 'alice')).toBe('home');
    await setDefaultRunner('alice', 'dev');
    expect(await runnerIdOfProject(project.id, 'alice')).toBe('home');
  });

  test('while no runner is chosen, none has lost its work', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('a', 'alice');
    runner('b', 'alice');
    expect([await runnerLostWork('a', 'px'), await runnerLostWork('a', null)]).toEqual([
      false,
      false,
    ]);
    await setDefaultRunner('alice', 'b');
    expect([await runnerLostWork('a', 'px'), await runnerLostWork('a', null)]).toEqual([
      true,
      true,
    ]);
  });

  test('a missing runner or project is no access', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('laptop', 'alice');
    expect(await canRunnerAccessProject('missing', 'px')).toBe(false);
    expect(await canRunnerAccessProject('laptop', 'missing')).toBe(false);
    expect(await getProjectRunnerSettings('missing')).toBeNull();
  });

  test("a collaborator is not given the runner of the owner's project", async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('rx', 'alice');
    await setProjectRunner('px', 'alice', 'rx');
    expect(await runnerIdOfProject('px', 'alice')).toBe('rx');
    expect(await runnerIdOfProject('px', 'bob')).toBeNull();
  });
});

describe('the project GitHub token', () => {
  beforeEach(async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    seedProject(testDb.db, { id: 'py', userId: 'alice' });
    runner('laptop', 'alice');
    runner('rx', 'alice', 'dedicated');
    runner('box', 'alice');
    await setProjectGithubToken('px', 'ghp_x');
    await setProjectRunner('px', 'alice', 'rx');
  });

  test("goes to a runner in the project's scope only, whoever owns the runner", async () => {
    await bindSandboxRunner('box', 't1');
    expect(await resolveProjectGithubToken('rx', 'px')).toBe('ghp_x');
    expect(await resolveProjectGithubToken('laptop', 'px')).toBeNull();
    expect(await resolveProjectGithubToken('box', 'px')).toBeNull();
    expect(await resolveProjectGithubToken('missing', 'px')).toBeNull();
  });

  test('is found without naming the project only for a runner pinned to exactly one', async () => {
    expect(await resolveProjectGithubToken('rx')).toBe('ghp_x');
    expect(await resolveProjectGithubToken('laptop')).toBeNull();
    expect(await resolveProjectGithubToken('missing')).toBeNull();
    // Pinned to two, the server cannot tell which one it asks for.
    await setProjectRunner('py', 'alice', 'rx');
    expect(await resolveProjectGithubToken('rx')).toBeNull();
    expect(await resolveProjectGithubToken('rx', 'px')).toBe('ghp_x');
  });

  test('is read by the server, and can be cleared', async () => {
    expect(await serverSideProjectGithubToken('px')).toBe('ghp_x');
    expect(await serverSideProjectGithubToken('py')).toBeNull();
    expect((await getProjectRunnerSettings('px'))?.hasGithubToken).toBe(true);

    await setProjectGithubToken('px', null);
    expect(await serverSideProjectGithubToken('px')).toBeNull();
    expect((await getProjectRunnerSettings('px'))?.hasGithubToken).toBe(false);
    expect(await resolveProjectGithubToken('rx', 'px')).toBeNull();
  });
});

describe('listeners of deleted runners', () => {
  test('one that throws stops neither the others nor the deletion', async () => {
    const heard: string[][] = [];
    const stop = [
      onRunnersDeleted(() => {
        throw new Error('session already closed');
      }),
      onRunnersDeleted((ids) => void heard.push([...ids])),
    ];
    try {
      runner('laptop', 'alice');
      expect(await canRunnerServeProjectless('laptop')).toBe(true);
      await testDb.db.delete(testDb.schema.runners);
      await runnersDeleted(['laptop']);
      expect(heard).toEqual([['laptop']]);
      expect(await canRunnerServeProjectless('laptop')).toBe(false);

      await runnersDeleted([]);
      expect(heard).toHaveLength(1);
    } finally {
      for (const unsubscribe of stop) unsubscribe();
    }
  });
});
