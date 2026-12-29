/**
 * runner-scope.ts — the project-runner-binding access rule (general vs
 * dedicated runners, project override, explicit grants, revocation).
 */
import { describe, test, expect, beforeEach } from 'bun:test';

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
  generalRunnerIdsForUser,
  grantProjectRunner,
  pinnedRunnerIdsForProject,
  revokeProjectRunner,
  setGeneralRunner,
  setProjectDedicatedRunner,
  setRunnerRole,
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
  const policy = (p: Partial<ProjectRunnerPolicy> = {}): ProjectRunnerPolicy => ({
    projectId: 'p',
    ownerId: 'alice',
    dedicatedRunnerId: null,
    grantedRunnerIds: [],
    ...p,
  });
  const r = (id: string, role: 'general' | 'dedicated', userId = 'alice'): RunnerScopeRecord => ({
    id,
    role,
    userId,
  });

  test('general runner serves a project without override', () => {
    expect(evaluateRunnerAccess(r('laptop', 'general'), policy())).toBe(true);
  });

  test('dedicated runner never serves an unrelated project', () => {
    expect(evaluateRunnerAccess(r('rx', 'dedicated'), policy())).toBe(false);
  });

  test('override pins the project to its dedicated runner', () => {
    const p = policy({ dedicatedRunnerId: 'rx' });
    expect(evaluateRunnerAccess(r('rx', 'dedicated'), p)).toBe(true);
    expect(evaluateRunnerAccess(r('laptop', 'general'), p)).toBe(false);
    expect(evaluateRunnerAccess(r('ry', 'dedicated'), p)).toBe(false);
  });

  test('explicit grant opens access for any runner', () => {
    const p = policy({ dedicatedRunnerId: 'rx', grantedRunnerIds: ['laptop', 'ry'] });
    expect(evaluateRunnerAccess(r('laptop', 'general'), p)).toBe(true);
    expect(evaluateRunnerAccess(r('ry', 'dedicated'), p)).toBe(true);
  });

  test("a collaborator's general runner is unaffected by the owner's override", () => {
    const p = policy({ dedicatedRunnerId: 'rx' });
    expect(evaluateRunnerAccess(r('bob-laptop', 'general', 'bob'), p)).toBe(true);
  });
});

describe('runner scope persistence', () => {
  test('dedicated override, grant and revoke', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    seedProject(testDb.db, { id: 'py', userId: 'alice' });
    runner('laptop', 'alice');
    runner('rx', 'alice', 'dedicated');
    runner('ry', 'alice', 'dedicated');

    // Defaults: general serves both, dedicated serves nothing.
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(true);
    expect(await canRunnerAccessProject('rx', 'px')).toBe(false);
    expect(await pinnedRunnerIdsForProject('px', 'alice')).toBeNull();

    const pinned = await setProjectDedicatedRunner('px', 'alice', 'rx');
    expect(pinned).toEqual({ ok: true, revokedRunnerIds: ['laptop'] });
    expect(await canRunnerAccessProject('rx', 'px')).toBe(true);
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(false);
    expect(await canRunnerAccessProject('rx', 'py')).toBe(false);
    expect(await canRunnerAccessProject('ry', 'px')).toBe(false);
    expect(await pinnedRunnerIdsForProject('px', 'alice')).toEqual(['rx']);

    expect(await grantProjectRunner('px', 'alice', 'ry')).toBe(true);
    expect(await canRunnerAccessProject('ry', 'px')).toBe(true);
    expect(await pinnedRunnerIdsForProject('px', 'alice')).toEqual(['rx', 'ry']);

    expect(await revokeProjectRunner('px', 'alice', 'ry')).toEqual({ ok: true, lostAccess: true });
    expect(await canRunnerAccessProject('ry', 'px')).toBe(false);

    // Clearing the override gives the project back to the general runner.
    const cleared = await setProjectDedicatedRunner('px', 'alice', null);
    expect(cleared).toEqual({ ok: true, revokedRunnerIds: ['rx'] });
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(true);
  });

  test('a pin to a runner that does not exist changes nothing', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('laptop', 'alice');
    expect(await setProjectDedicatedRunner('px', 'alice', 'missing')).toEqual({
      ok: false,
      revokedRunnerIds: [],
    });
    expect(await pinnedRunnerIdsForProject('px', 'alice')).toBeNull();
    expect(await canRunnerAccessProject('laptop', 'px')).toBe(true);
  });

  test('a pin revokes no granted runner, nor one that had no access', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    for (const id of ['rx', 'granted', 'idle']) runner(id, 'alice', 'dedicated');
    await grantProjectRunner('px', 'alice', 'granted');
    expect(await setProjectDedicatedRunner('px', 'alice', 'rx')).toEqual({
      ok: true,
      revokedRunnerIds: [],
    });
  });

  test("cannot pin or grant another user's runner, or someone else's project", async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('bob-r', 'bob', 'dedicated');
    runner('rx', 'alice', 'dedicated');
    expect((await setProjectDedicatedRunner('px', 'alice', 'bob-r')).ok).toBe(false);
    expect(await grantProjectRunner('px', 'alice', 'bob-r')).toBe(false);
    expect((await setProjectDedicatedRunner('px', 'bob', 'rx')).ok).toBe(false);
  });

  test('projectless work only on general runners', async () => {
    runner('laptop', 'alice');
    runner('rx', 'alice', 'dedicated');
    expect(await canRunnerServeProjectless('laptop')).toBe(true);
    expect(await canRunnerServeProjectless('rx')).toBe(false);
    expect(await canRunnerServeProjectless('missing')).toBe(false);
  });

  test('the chosen general runner is the only candidate, and is user-scoped', async () => {
    runner('a', 'alice');
    runner('b', 'alice');
    runner('d', 'alice', 'dedicated');
    runner('bob-r', 'bob');
    expect(await setGeneralRunner('alice', 'b')).toBe(true);
    expect(await generalRunnerIdsForUser('alice')).toEqual(['b']);
    expect(await setGeneralRunner('alice', 'bob-r')).toBe(false);

    // A sandbox stays its thread's own, and the choice made before stays.
    runner('box', 'alice', 'sandbox');
    expect(await setGeneralRunner('alice', 'box')).toBe(false);
    expect(await generalRunnerIdsForUser('alice')).toEqual(['b']);

    // Designating a dedicated runner as general switches its role.
    expect(await setGeneralRunner('alice', 'd')).toBe(true);
    expect((await generalRunnerIdsForUser('alice'))[0]).toBe('d');
    await setRunnerRole('d', 'dedicated');
    // A choice that is no longer a general runner is no choice.
    expect((await generalRunnerIdsForUser('alice')).sort()).toEqual(['a', 'b']);
  });

  test('once a general runner is chosen, no other general runner works for a project', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('a', 'alice');
    runner('b', 'alice');
    expect(await canRunnerAccessProject('b', 'px')).toBe(true);
    expect(await canRunnerServeProjectless('b')).toBe(true);

    await setGeneralRunner('alice', 'a');
    expect(await canRunnerAccessProject('a', 'px')).toBe(true);
    expect(await canRunnerAccessProject('b', 'px')).toBe(false);
    expect(await canRunnerServeProjectless('b')).toBe(false);

    // A grant of the project still counts, for that project only.
    await grantProjectRunner('px', 'alice', 'b');
    expect(await canRunnerAccessProject('b', 'px')).toBe(true);
    expect(await canRunnerServeProjectless('b')).toBe(false);

    await setGeneralRunner('alice', null);
    expect(await canRunnerServeProjectless('b')).toBe(true);
  });

  test('a missing runner or project is no access', async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('laptop', 'alice');
    expect(await canRunnerAccessProject('missing', 'px')).toBe(false);
    expect(await canRunnerAccessProject('laptop', 'missing')).toBe(false);
    expect(await getProjectRunnerSettings('missing')).toBeNull();
  });

  test("a collaborator is not given the owner's pinned runners", async () => {
    seedProject(testDb.db, { id: 'px', userId: 'alice' });
    runner('rx', 'alice', 'dedicated');
    await setProjectDedicatedRunner('px', 'alice', 'rx');
    expect(await pinnedRunnerIdsForProject('px', 'alice')).toEqual(['rx']);
    expect(await pinnedRunnerIdsForProject('px', 'bob')).toBeNull();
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
    await setProjectDedicatedRunner('px', 'alice', 'rx');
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
    await setProjectDedicatedRunner('py', 'alice', 'rx');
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
