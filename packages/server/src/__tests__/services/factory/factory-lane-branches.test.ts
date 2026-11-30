import { beforeEach, describe, expect, test } from 'bun:test';

import { createFactoryLanesRepository } from '../../../services/factory/lanes/factory-lanes.js';
import { createLaneBranches } from '../../../services/factory/settings/factory-lane-branches.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { present } from '../../helpers/builders-services.js';
import { createTestDb, seedProject, seedProjectMember } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let ids = 0;

beforeEach(async () => {
  testDb = createTestDb();
  ids = 0;
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const svc = createFactorySettingsService({ newId: () => `f${++ids}` });
  (await svc.save('alice', 'p1', { enabled: true, baseBranch: 'master' }))._unsafeUnwrap();
  const factoryId = present((await svc.factoryId('alice', 'p1'))._unsafeUnwrap(), 'a factory');
  (
    await createFactoryLanesRepository().ensure(factoryId, {
      name: 'posthog',
      branch: 'lane/posthog',
    })
  )._unsafeUnwrap();
  testDb.sqlite.run(
    `UPDATE factory_lanes SET last_synced_base_sha = 'old', last_synced_at = '2026-11-29T10:00:00Z', sync_started_at = '2026-11-29T10:00:00Z'`,
  );
});

const lane = () =>
  present(
    testDb.sqlite
      .query<
        {
          base_branch: string | null;
          finish_branch: string | null;
          last_synced_base_sha: string | null;
          sync_started_at: string | null;
        },
        []
      >(
        'SELECT base_branch, finish_branch, last_synced_base_sha, sync_started_at FROM factory_lanes',
      )
      .get(),
    'the lane',
  );

const branches = (exists: (branch: string) => boolean | null = () => true) =>
  createLaneBranches({
    lanes: createFactoryLanesRepository(),
    branchExists: async (branch) => exists(branch),
  });

describe('changing the branches of an existing lane', () => {
  test('a new base is stored and the lane forgets what it last synced with', async () => {
    const result = (
      await branches().set('alice', 'p1', 'posthog', { baseBranch: 'qa' })
    )._unsafeUnwrap();
    expect(result).toEqual({ baseBranch: 'qa', finishBranch: null, baseChanged: true });
    expect(lane()).toEqual({
      base_branch: 'qa',
      finish_branch: null,
      last_synced_base_sha: null,
      sync_started_at: null,
    });
  });

  test('a finish branch alone leaves the sync as it was, even mid-sync', async () => {
    testDb.sqlite.run(`UPDATE factory_lanes SET sync_state = 'checking'`);
    const result = (
      await branches().set('alice', 'p1', 'posthog', { finishBranch: 'qa' })
    )._unsafeUnwrap();
    expect(result.baseChanged).toBe(false);
    expect(lane()).toMatchObject({ finish_branch: 'qa', last_synced_base_sha: 'old' });
  });

  test('empty goes back to the factory setting; the same value is a no-op', async () => {
    (await branches().set('alice', 'p1', 'posthog', { baseBranch: 'qa' }))._unsafeUnwrap();
    const same = (
      await branches().set('alice', 'p1', 'posthog', { baseBranch: 'QA' })
    )._unsafeUnwrap();
    expect(same.baseChanged).toBe(false);
    const cleared = (
      await branches().set('alice', 'p1', 'posthog', { baseBranch: '' })
    )._unsafeUnwrap();
    expect(cleared).toMatchObject({ baseBranch: null, baseChanged: true });
    expect(lane().base_branch).toBeNull();
  });

  test('the base cannot change while a sync runs or waits for a person', async () => {
    for (const state of ['merging', 'resolving', 'checking', 'needs_human']) {
      testDb.sqlite.run(`UPDATE factory_lanes SET sync_state = '${state}'`);
      const refused = (
        await branches().set('alice', 'p1', 'posthog', { baseBranch: 'qa' })
      )._unsafeUnwrapErr();
      expect(refused.kind).toBe('invalid');
    }
    expect(lane().base_branch).toBeNull();
  });

  test('nothing changes while the finish pull request is open or once finished', async () => {
    testDb.sqlite.run(`UPDATE factory_lanes SET finish_pr_number = 12`);
    const open = (
      await branches().set('alice', 'p1', 'posthog', { finishBranch: 'qa' })
    )._unsafeUnwrapErr();
    expect(open.message).toContain('#12');
    testDb.sqlite.run(`UPDATE factory_lanes SET finish_pr_number = NULL, state = 'finished'`);
    expect(
      (await branches().set('alice', 'p1', 'posthog', { baseBranch: 'qa' }))._unsafeUnwrapErr()
        .kind,
    ).toBe('invalid');
    expect(lane()).toMatchObject({ base_branch: null, finish_branch: null });
  });

  test('refuses the lane itself, another lane, a sync scratch branch and a missing branch', async () => {
    for (const branch of ['lane/posthog', 'lane/other', 'factory/sync/posthog']) {
      const refused = (
        await branches().set('alice', 'p1', 'posthog', { baseBranch: branch })
      )._unsafeUnwrapErr();
      expect(refused.kind).toBe('invalid');
    }
    const missing = (
      await branches((b) => b !== 'qa').set('alice', 'p1', 'posthog', { finishBranch: 'qa' })
    )._unsafeUnwrapErr();
    expect(missing.message).toContain('does not exist');
    // GitHub unreadable: the change goes through.
    (
      await branches(() => null).set('alice', 'p1', 'posthog', { finishBranch: 'qa' })
    )._unsafeUnwrap();
    expect(lane().finish_branch).toBe('qa');
  });

  test('needs steer on the project, and an unknown lane is not found', async () => {
    seedProjectMember(testDb.db, { projectId: 'p1', userId: 'vic', role: 'viewer' });
    expect(
      (await branches().set('vic', 'p1', 'posthog', { baseBranch: 'qa' }))._unsafeUnwrapErr().kind,
    ).toBe('forbidden');
    expect(
      (await branches().set('alice', 'p1', 'nope', { baseBranch: 'qa' }))._unsafeUnwrapErr().kind,
    ).toBe('not-found');
  });
});
