/**
 * Run control through an explicit engine (openspec factory-admission-decision,
 * D8): hold, release and stop act on the GitHub port, the flows and the
 * factory's poll the engine gives, with no watcher started. Real test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { err, errAsync, okAsync } from 'neverthrow';

import { noteOwnerFollowUp } from '../../../services/factory/engine/factory-follow-ups.js';
import {
  createFactoryRunControl,
  onFactoryThreadTerminal,
} from '../../../services/factory/engine/factory-run-control.js';
import {
  processFactoryEngine,
  type FactoryEngine,
} from '../../../services/factory/engine/factory-watcher.js';
import type { FactoryHost } from '../../../services/factory/host/index.js';
import { HIGH_RISK_HOLD } from '../../../services/factory/runs/factory-runs-model.js';
import {
  createFactoryRunsRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  testDb = createTestDb();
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

async function enableFactory(): Promise<string> {
  const settings = createFactorySettingsService();
  const saved = await settings.save('alice', 'p1', { enabled: true, mode: 'automatic' });
  if (saved.isErr()) throw new Error(saved.error.message);
  const id = await settings.factoryId('alice', 'p1');
  if (id.isErr() || !id.value) throw new Error('no factory id');
  return id.value;
}

async function seedRun(factoryId: string, state: FactoryRunView['state']): Promise<FactoryRunView> {
  return (
    await createFactoryRunsRepository().start({ factoryId, issueNumber: 7, threadIds: [], state })
  )._unsafeUnwrap();
}

/**
 * An engine whose GitHub port records relabels, and which records its other
 * calls. `blocked` makes its threads unable to start (a sandbox down).
 */
function fakeEngine(pullHeadSha: string | null = null, { blocked = false } = {}) {
  const relabels: Array<{ issue: number; remove?: string; add?: string }> = [];
  const stopped: string[] = [];
  const poked: string[] = [];
  const cancelledMerges: number[] = [];
  const github: Pick<FactoryHost, 'relabelIssue' | 'resolveRepo'> & {
    pullRequests: Pick<FactoryHost['pullRequests'], 'pullHead' | 'cancelMerge'>;
  } = {
    resolveRepo: async () => 'o/r',
    relabelIssue: (_reader, issue, labels) => {
      relabels.push({ issue, ...labels });
      return okAsync(undefined);
    },
    // The approval reads the pull request's head to know whether only the merge is left.
    pullRequests: {
      pullHead: () =>
        pullHeadSha
          ? okAsync({ sha: pullHeadSha, baseRef: 'main', autoMerge: false })
          : errAsync({ kind: 'github-error' as const, message: 'no head' }),
      cancelMerge: (pr) => {
        cancelledMerges.push(pr.number);
        return okAsync('cancelled' as const);
      },
    },
  };
  const engine: FactoryEngine = {
    // SAFETY: run control calls only `resolveRepo`, `relabelIssue` and `pullRequests.pullHead` / `cancelMerge` on the port here.
    github: () => github as FactoryHost,
    runnerPorts: () => null,
    browserEvents: () => undefined,
    stopFlow: (runId) => {
      stopped.push(runId);
    },
    poke: async (factoryId) => {
      poked.push(factoryId);
    },
    splitParked: async () => err('not in this test'),
    checkTarget: async () =>
      blocked ? { reason: 'sandboxes cannot start now' } : { mode: 'worktree', repo: 'o/r' },
  };
  return { engine, relabels, stopped, poked, cancelledMerges };
}

describe('run control with an explicit engine', () => {
  test('hold swaps the label for on-hold, and release swaps them back', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const { engine, relabels } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const held = await control.hold('alice', factoryId, run.id, 'blocked upstream');
    expect(held._unsafeUnwrap()).toMatchObject({ state: 'on_hold' });
    expect(relabels).toEqual([{ issue: 7, remove: 'ready-for-agent', add: 'on-hold' }]);

    const released = await control.release(factoryId, run.id);
    expect(released.isOk()).toBe(true);
    expect(relabels.at(-1)).toEqual({ issue: 7, remove: 'on-hold', add: 'ready-for-agent' });
  });

  test("stop ends the run's flow through the engine", async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'working');
    const { engine, stopped } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const result = await control.stop('alice', factoryId, run.id);
    expect(result.isOk()).toBe(true);
    expect(stopped).toEqual([run.id]);
  });

  // A run waiting on GitHub's auto-merge (or its merge queue) was merged by
  // GitHub after the member stopped it: Stop now takes that merge back.
  test("stop takes back GitHub's auto-merge and queue entry of the run's pull request", async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human');
    await createFactoryRunsRepository().update(run.id, { prUrl: 'https://github.com/o/r/pull/9' });
    const { engine, cancelledMerges } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    expect((await control.stop('alice', factoryId, run.id))._unsafeUnwrap().state).toBe('stopped');
    expect(cancelledMerges).toEqual([9]);
  });

  // CodeRabbit on PR #666: the pull request was found through `checkTarget`,
  // so a factory whose sandboxes were down took back nothing on Stop.
  test("stop takes back the merge while the factory's threads cannot start", async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'waiting_human');
    await createFactoryRunsRepository().update(run.id, { prUrl: 'https://github.com/o/r/pull/9' });
    const { engine, cancelledMerges } = fakeEngine(null, { blocked: true });
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    expect((await control.stop('alice', factoryId, run.id))._unsafeUnwrap().state).toBe('stopped');
    expect(cancelledMerges).toEqual([9]);
  });

  test('stop of a run with no pull request takes back nothing', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'working');
    const { engine, cancelledMerges } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    expect((await control.stop('alice', factoryId, run.id)).isOk()).toBe(true);
    expect(cancelledMerges).toEqual([]);
  });

  // A member's follow-up in the implementing thread pushed a new head while
  // the parked run still waited on GitHub's auto-merge: GitHub could merge it
  // before the reopened run came back through review.
  test("a take-over turns GitHub's auto-merge off before the run is reopened", async () => {
    const factoryId = await enableFactory();
    const repo = createFactoryRunsRepository();
    const run = (
      await repo.start({ factoryId, issueNumber: 7, threadIds: ['t-take'], state: 'working' })
    )._unsafeUnwrap();
    (await repo.updateInFlight(run.id, { state: 'waiting_human' }))._unsafeUnwrap();
    await repo.update(run.id, { prUrl: 'https://github.com/o/r/pull/9' });
    testDb.sqlite
      .query('UPDATE factory_runs SET completed_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), run.id);
    const { engine, cancelledMerges } = fakeEngine();

    noteOwnerFollowUp('t-take');
    await onFactoryThreadTerminal('t-take', 'completed', engine);
    expect(cancelledMerges).toEqual([9]);
    expect((await repo.get(run.id))._unsafeUnwrap()!.state).not.toBe('waiting_human');
  });

  test('a retry pokes the factory through the engine', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const { engine, poked } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    const retried = await control.retry(factoryId, run.id);
    expect(retried.isOk()).toBe(true);
    expect(poked).toEqual([factoryId]);
  });

  // Issue #611: Stop ended a run with no way back (only hold + release, which
  // nobody would guess). A stopped run is retried, and gets its label back.
  test('a stopped run is retried, and its issue gets the label Stop took off', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'working');
    const { engine, relabels } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    expect((await control.stop('alice', factoryId, run.id))._unsafeUnwrap().state).toBe('stopped');
    expect(relabels).toEqual([{ issue: 7, remove: 'ready-for-agent' }]);

    const retried = await control.retry(factoryId, run.id);
    expect(retried._unsafeUnwrap().state).not.toBe('stopped');
    expect(relabels.at(-1)).toEqual({ issue: 7, add: 'ready-for-agent' });
  });

  test('a stopped run is not taken over by a follow-up in its thread: only a retry', async () => {
    const factoryId = await enableFactory();
    const repo = createFactoryRunsRepository();
    const run = (
      await repo.start({ factoryId, issueNumber: 8, threadIds: ['t-stopped'], state: 'stopped' })
    )._unsafeUnwrap();
    expect((await repo.reopenableByThread('t-stopped'))._unsafeUnwrap()).toEqual([]);
    const failed = (
      await repo.start({ factoryId, issueNumber: 9, threadIds: ['t-failed'], state: 'failed' })
    )._unsafeUnwrap();
    expect((await repo.reopenableByThread('t-failed'))._unsafeUnwrap().map((r) => r.id)).toEqual([
      failed.id,
    ]);
    expect(run.state).toBe('stopped');
  });

  test('archiving a stopped run marks it done and keeps the label off its issue', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'no_change');
    const { engine, relabels } = fakeEngine();
    const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

    expect((await control.markDone(factoryId, run.id))._unsafeUnwrap().state).toBe('done');
    // A run that ended with no change still carried its label: Archive takes it off.
    expect(relabels).toEqual([{ issue: 7, remove: 'ready-for-agent' }]);
  });

  // Approving the held commit left only the merge, yet it started the flow over and could
  // wait for a free slot: CI, review and proof ran again on the commit they had passed.
  describe('approving a held high-risk merge', () => {
    const HELD = 'c2b585c51b2e4d6f8a90';

    async function heldRun(factoryId: string, issueNumber: number) {
      const repo = createFactoryRunsRepository();
      const run = (
        await repo.start({ factoryId, issueNumber, threadIds: ['t-impl'], state: 'waiting_human' })
      )._unsafeUnwrap();
      await repo.update(run.id, {
        prUrl: 'https://github.com/o/r/pull/9',
        failureReason: HIGH_RISK_HOLD,
        risk: { headSha: HELD, level: 'high', reasons: ['sensitive'], changedLines: 3, paths: [] },
      });
      const { workflowNodeExecutions } = await import('../../../db/schema.js');
      testDb.db
        .insert(workflowNodeExecutions)
        .values({
          runId: run.id,
          nodeId: 'ci',
          visit: '1',
          attempt: 1,
          status: 'succeeded',
          startedAt: 1,
        })
        .run();
      return run;
    }

    const journalOf = async (runId: string) => {
      const { workflowNodeExecutions } = await import('../../../db/schema.js');
      const { eq } = await import('drizzle-orm');
      return testDb.db
        .select()
        .from(workflowNodeExecutions)
        .where(eq(workflowNodeExecutions.runId, runId))
        .all();
    };

    test('on the commit still at the head: back in flight at its merge, without waiting for a slot', async () => {
      const factoryId = await enableFactory();
      const settings = createFactorySettingsService();
      (await settings.save('alice', 'p1', { enabled: true, maxConcurrent: 1 }))._unsafeUnwrap();
      // Every slot is taken by another run.
      await seedRun(factoryId, 'working');
      const run = await heldRun(factoryId, 8);
      const { engine } = fakeEngine(HELD);
      const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

      const approved = await control.approveMerge('alice', factoryId, run.id, HELD);
      expect(approved._unsafeUnwrap().run).toMatchObject({
        state: 'pr_open',
        threadIds: ['t-impl'],
      });
      // The steps it passed are not run again: its journal is kept.
      expect(await journalOf(run.id)).toHaveLength(1);
      // #619: reopened as `queued`, its merge step was refused the merge stage,
      // stopped itself and was resumed every tick while GitHub merged the pull
      // request. The run it reopens enters its merge.
      const repo = createFactoryRunsRepository();
      expect((await repo.enterStage(run.id, 'merge'))._unsafeUnwrap()).toBe(true);
    });

    test('a head that moved since: a plain retry, its checks run again', async () => {
      const factoryId = await enableFactory();
      const run = await heldRun(factoryId, 8);
      const { engine } = fakeEngine('d'.repeat(20));
      const control = createFactoryRunControl(createFactoryRunsRepository(), engine);

      (await control.approveMerge('alice', factoryId, run.id, HELD))._unsafeUnwrap();
      expect(await journalOf(run.id)).toHaveLength(0);
    });
  });

  test("with no watcher running, the process's engine answers as not running", async () => {
    expect(processFactoryEngine.github()).toBeNull();
    expect(processFactoryEngine.runnerPorts()).toBeNull();
    expect(processFactoryEngine.browserEvents()).toBeUndefined();
    expect(await processFactoryEngine.checkTarget({} as never)).toBeNull();
    expect((await processFactoryEngine.splitParked({} as never)).isErr()).toBe(true);
  });

  test('a hold with no watcher running holds the run and leaves the labels alone', async () => {
    const factoryId = await enableFactory();
    const run = await seedRun(factoryId, 'failed');
    const control = createFactoryRunControl(createFactoryRunsRepository(), processFactoryEngine);

    const held = await control.hold('alice', factoryId, run.id, 'why');
    expect(held._unsafeUnwrap()).toMatchObject({ state: 'on_hold' });
  });
});
