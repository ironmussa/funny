/**
 * A run's branch flow as the server sends it (issue #618): its head branch,
 * the base of its pull request as the factory last saw it, and the problem the
 * server decided. Real test DB, so the stored `pr_base` column is read back.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { factoryBaseMissingText, factoryRunBranchProblem } from '@funny/shared/contracts/factory';

import { withRunOffersAndWaits } from '../../../services/factory/engine/index.js';
import {
  createFactoryRunsRepository,
  type FactoryRunView,
  type UpdateRunInput,
} from '../../../services/factory/runs/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

beforeEach(async () => {
  const testDb = createTestDb();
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
    .insert(testDb.schema.factorySettings)
    .values({
      id: 'f1',
      projectId: 'p1',
      userId: 'alice',
      enabled: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as typeof testDb.schema.factorySettings.$inferInsert)
    .run();
});

/** A run admitted on `baseBranch` (of `lane`), with `update` written by its flow, as a reader gets it. */
async function viewOf(
  baseBranch: string | null,
  update: UpdateRunInput = {},
  lane: string | null = null,
) {
  const runs = createFactoryRunsRepository();
  const run = (
    await runs.start({ factoryId: 'f1', issueNumber: 591, state: 'queued', baseBranch, lane })
  )._unsafeUnwrap();
  if (Object.keys(update).length > 0) {
    (await runs.updateInFlight(run.id, update))._unsafeUnwrap();
  }
  const stored = (await runs.get(run.id))._unsafeUnwrap() as FactoryRunView;
  return withRunOffersAndWaits(stored, [stored]);
}

const PR = 'https://github.com/o/r/pull/606';

describe('the run view of a run branch flow', () => {
  test('carries the branch the agent pushes and its pull request base', async () => {
    const view = await viewOf('master', { state: 'pr_open', prUrl: PR, prBase: 'master' });
    expect(view.headBranch).toBe(`factory/issue-591-${view.id.slice(0, 8)}`);
    expect(view.baseBranch).toBe('master');
    expect(view.prBase).toBe('master');
    expect(view.branchProblem).toBeNull();
  });

  test('a run without a pull request, or from before the column, has no pull request base', async () => {
    const view = await viewOf('master', { state: 'working' });
    expect(view.prBase).toBeNull();
    expect(view.branchProblem).toBeNull();
  });

  test("a lane's run merging into the lane's branch has no problem", async () => {
    const view = await viewOf(
      'lane/posthog',
      { state: 'pr_open', prUrl: PR, prBase: 'lane/posthog' },
      'posthog',
    );
    expect(view.lane).toBe('posthog');
    expect(view.prBase).toBe('lane/posthog');
    expect(view.branchProblem).toBeNull();
  });

  test('a pull request merging into another branch than the run base is a mismatch', async () => {
    const view = await viewOf('qa', { state: 'pr_open', prUrl: PR, prBase: 'master' });
    expect(view.branchProblem).toEqual({
      kind: 'pr-base-mismatch',
      prBase: 'master',
      baseBranch: 'qa',
    });
  });

  test('a run parked because its base is gone reports the missing base', async () => {
    const view = await viewOf('release/old', {
      state: 'waiting_human',
      prUrl: PR,
      prBase: 'release/old',
      failureReason: factoryBaseMissingText('release/old'),
    });
    expect(view.branchProblem).toEqual({ kind: 'base-missing', branch: 'release/old' });
  });
});

describe('factoryRunBranchProblem', () => {
  const run = {
    baseBranch: 'master',
    prBase: null,
    waitReason: null,
    failureReason: null,
    stackedOn: null,
  };

  test('a queued run held on a missing base names the branch of its wait reason', () => {
    expect(
      factoryRunBranchProblem({
        ...run,
        baseBranch: null,
        waitReason: { kind: 'base-missing', detail: 'factory/old' },
      }),
    ).toEqual({ kind: 'base-missing', branch: 'factory/old' });
  });

  test("a stacked run's pull request on its blocker's branch is no mismatch until the blocker lands", () => {
    const stacked = {
      ...run,
      prBase: 'factory/issue-1-aaaaaaaa',
      stackedOn: { branch: 'factory/issue-1-aaaaaaaa', retargeted: false },
    };
    expect(factoryRunBranchProblem(stacked)).toBeNull();
    expect(
      factoryRunBranchProblem({
        ...stacked,
        stackedOn: { ...stacked.stackedOn, retargeted: true },
      }),
    ).toEqual({
      kind: 'pr-base-mismatch',
      prBase: 'factory/issue-1-aaaaaaaa',
      baseBranch: 'master',
    });
  });

  test('a run without a base yet has no mismatch', () => {
    expect(factoryRunBranchProblem({ ...run, baseBranch: null, prBase: 'master' })).toBeNull();
  });
});
