/**
 * What a run waits for, as the run lists send it (`activeWait`, issue #619,
 * openspec factory-run-waits): the merge lane's holder read from the
 * concurrency leases, the merge lane's own record, and an approval. Real test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { withRunsOffersAndWaits } from '../../../services/factory/engine/factory-run-offers.js';
import { laneWaitsOf } from '../../../services/factory/engine/factory-run-wait-facts.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { enqueueWaiter, putLease } from '../../../services/workflow-engine/lease-store.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const LANE = 'merge:o/r:master';
const HEAD = 'ab341c9aa';
const FAR = Date.now() + 60 * 60 * 1000;

const passedReview = (sha: string) => ({
  sha,
  verdict: 'pass' as const,
  findings: [],
  reviewedAt: '2026-12-14T10:00:00Z',
});

async function factoryFor(userId: string, projectId: string): Promise<string> {
  const settings = createFactorySettingsService();
  (await settings.save(userId, projectId, { enabled: true }))._unsafeUnwrap();
  const found = await settings.factoryId(userId, projectId);
  if (found.isErr() || !found.value) throw new Error('no factory id');
  return found.value;
}

/** A run at `merge` with a passing review of its head, of risk `level`. */
async function atMerge(
  factoryId: string,
  issueNumber: number,
  state: 'reviewing' | 'merging',
  level: 'low' | 'high' = 'low',
) {
  const runs = createFactoryRunsRepository();
  const run = (
    await runs.start({ factoryId, issueNumber, threadIds: ['t'], state, currentStep: 'merge' })
  )._unsafeUnwrap();
  (
    await runs.update(run.id, {
      reviews: [passedReview(HEAD)],
      risk: { headSha: HEAD, level, reasons: level === 'high' ? ['size'] : [] },
      // What its flow records when it starts: its effective auto-merge policy.
      autoMerge: 'low_risk',
    })
  )._unsafeUnwrap();
  return run.id;
}

const listed = async (factoryId: string) =>
  withRunsOffersAndWaits((await createFactoryRunsRepository().list(factoryId))._unsafeUnwrap());

describe('what a run waits for, in the run lists', () => {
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
  });

  test('a run queued for the merge lane names the issue of the run that holds it (#589 behind #591)', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const holder = await atMerge(factoryId, 591, 'merging');
    const waiting = await atMerge(factoryId, 589, 'reviewing');
    await putLease(LANE, `${holder}/merge/0`, Date.now(), FAR);
    await enqueueWaiter({
      group: LANE,
      holder: `${waiting}/merge/0`,
      limit: 1,
      priority: 0,
      at: Date.now(),
      expiresAt: FAR,
    });

    const runs = await listed(factoryId);

    expect(runs.find((run) => run.id === waiting)?.activeWait).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // The holder merges: no wait recorded by its lane, so its state says it.
    expect(runs.find((run) => run.id === holder)?.activeWait).toBeNull();
  });

  test('a high-risk run waiting for the lane needs approval first (#593)', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const holder = await atMerge(factoryId, 591, 'merging');
    const waiting = await atMerge(factoryId, 593, 'reviewing', 'high');
    await putLease(LANE, `${holder}/merge/0`, Date.now(), FAR);
    await enqueueWaiter({
      group: LANE,
      holder: `${waiting}/merge/0`,
      limit: 1,
      priority: 0,
      at: Date.now(),
      expiresAt: FAR,
    });

    const runs = await listed(factoryId);

    expect(runs.find((run) => run.id === waiting)?.activeWait).toEqual({
      kind: 'needs-approval',
      lane: { behindIssue: 591 },
    });
  });

  test('a merging run waiting on CI after its lane updated the branch lists the pending checks', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const id = await atMerge(factoryId, 591, 'merging');
    (
      await createFactoryRunsRepository().update(id, {
        mergeWait: { kind: 'ci', pendingChecks: ['security'] },
      })
    )._unsafeUnwrap();

    const [run] = await listed(factoryId);
    expect(run?.activeWait).toEqual({ kind: 'merging-ci', pendingChecks: ['security'] });

    // Cleared: back to its state alone.
    (await createFactoryRunsRepository().update(id, { mergeWait: null }))._unsafeUnwrap();
    const [cleared] = await listed(factoryId);
    expect(cleared?.mergeWait).toBeNull();
    expect(cleared?.activeWait).toBeNull();
  });

  test('a run whose CI reads GitHub refuses waits for GitHub, with the reset time (#771)', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const started = (
      await runs.start({
        factoryId,
        issueNumber: 771,
        threadIds: ['t'],
        state: 'waiting_ci',
        currentStep: 'wait_ci',
      })
    )._unsafeUnwrap();
    const wait = {
      kind: 'github' as const,
      cause: 'rate-limited' as const,
      resetAt: '2026-12-16T04:00:00.000Z',
    };
    (await runs.update(started.id, { mergeWait: wait }))._unsafeUnwrap();
    expect((await listed(factoryId))[0]?.activeWait).toEqual(wait);

    (await runs.update(started.id, { mergeWait: null }))._unsafeUnwrap();
    expect((await listed(factoryId))[0]?.activeWait).toBeNull();
  });

  test('a stacked run whose checks passed waits for the run it is stacked on (#796 behind #772)', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const started = await runs.start({
      factoryId,
      issueNumber: 796,
      threadIds: ['t'],
      state: 'waiting_ci',
      currentStep: 'ci',
    });
    const { id } = started._unsafeUnwrap();
    const stackedOn = { runId: 'b', issueNumber: 772, branch: 'factory/b', retargeted: false };
    (await runs.update(id, { stackedOn, mergeWait: { kind: 'blocker' } }))._unsafeUnwrap();

    expect((await listed(factoryId))[0]?.activeWait).toEqual({ kind: 'blocker', issue: 772 });
  });

  test("a merging run in GitHub's merge queue carries its position", async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const id = await atMerge(factoryId, 591, 'merging');
    (
      await createFactoryRunsRepository().update(id, {
        mergeWait: { kind: 'queue', position: 2 },
      })
    )._unsafeUnwrap();

    const [run] = await listed(factoryId);
    expect(run?.activeWait).toEqual({ kind: 'merge-queue', position: 2 });
  });
});

describe('laneWaitsOf', () => {
  test('a waiter gathered into a running batch, another node, or a holder that is not a run', () => {
    const waits = laneWaitsOf(
      {
        leases: [{ group: LANE, holder: 'lane-sync:qa' }],
        waiters: [
          { group: LANE, holder: 'r1/merge/0', leader: null },
          { group: LANE, holder: 'r2/merge/0', leader: 'r0/merge/0' },
          { group: 'review:f1', holder: 'r3/review/0', leader: null },
          { group: LANE, holder: 'r4/merge/0', leader: null },
        ],
      },
      new Set(['r1', 'r2', 'r3']),
    );
    // r1 waits behind a holder that is not a run; r2 is merged by its batch;
    // r3 waits for another group; r4 is not one of the runs asked about.
    expect([...waits]).toEqual([['r1', null]]);
  });
});
