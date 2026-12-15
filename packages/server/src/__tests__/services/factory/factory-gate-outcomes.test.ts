/**
 * The gate outcome writer on the migrated test DB (openspec factory-gate-outcomes).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import {
  noteGateOutcome,
  noteGateResolution,
  readGateOutcomes,
  recordGateOutcome,
  resolveGateOutcomes,
} from '../../../services/factory/runs/factory-gate-outcomes.js';
import { HIGH_RISK_HOLD } from '../../../services/factory/runs/factory-runs-model.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let factoryId: string;
let runId: string;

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
  const settings = createFactorySettingsService();
  (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
  runId = (
    await createFactoryRunsRepository().start({
      factoryId,
      issueNumber: 7,
      threadIds: [],
      state: 'working',
    })
  )._unsafeUnwrap().id;
});

const at = (iso: string) => () => new Date(iso);

describe('gate outcomes', () => {
  test('a failing review is open, with its thread and its cost', async () => {
    seedThread(testDb.db, { id: 'rev', projectId: 'p1', userId: 'alice' });
    const { threads } = await import('../../../db/schema.js');
    testDb.db.update(threads).set({ cost: 0.42 }).where(eq(threads.id, 'rev')).run();

    const record = (
      await recordGateOutcome({
        runId,
        factoryId,
        gate: 'review',
        outcome: 'fail',
        headSha: 'A',
        reason: 'findings',
        threadId: 'rev',
      })
    )._unsafeUnwrap();
    expect(record).toMatchObject({
      gate: 'review',
      outcome: 'fail',
      mode: 'enforce',
      state: 'open',
      threadId: 'rev',
      costUsd: 0.42,
      resolvedBy: null,
    });
  });

  test('the same gate passing on a new commit resolves it as fixed by the agent', async () => {
    await recordGateOutcome({ runId, factoryId, gate: 'review', outcome: 'fail', headSha: 'A' });
    const pass = (
      await recordGateOutcome({ runId, factoryId, gate: 'review', outcome: 'pass', headSha: 'B' })
    )._unsafeUnwrap();
    expect(pass.state).toBe('resolved');
    const rows = (await readGateOutcomes(factoryId, '1970-01-01'))._unsafeUnwrap();
    expect(rows.find((row) => row.headSha === 'A')).toMatchObject({
      state: 'resolved',
      resolvedBy: 'agent',
      carriedSha: 'B',
    });
  });

  test('a record is resolved once: a second resolution changes nothing', async () => {
    await recordGateOutcome({ runId, factoryId, gate: 'risk', outcome: 'hold', headSha: 'A' });
    const first = await resolveGateOutcomes(
      runId,
      { kind: 'person', gates: ['risk'], sha: 'A' },
      at('2026-12-14T10:00:00.000Z'),
    );
    expect(first._unsafeUnwrap()).toBe(1);
    expect((await resolveGateOutcomes(runId, { kind: 'merged', sha: 'M' }))._unsafeUnwrap()).toBe(
      0,
    );
    const [risk] = (await readGateOutcomes(factoryId, '1970-01-01'))._unsafeUnwrap();
    expect(risk).toMatchObject({
      resolvedBy: 'person',
      carriedSha: 'A',
      resolvedAt: '2026-12-14T10:00:00.000Z',
    });
  });

  test('a step that decides the same thing at every poll writes one record', async () => {
    // #619 (2026-12-14) had 12 risk holds and 13 waived proofs for one commit.
    const hold = { runId, factoryId, gate: 'risk', outcome: 'hold', headSha: 'A' } as const;
    const first = (await recordGateOutcome({ ...hold, reason: HIGH_RISK_HOLD }))._unsafeUnwrap();
    const again = (await recordGateOutcome({ ...hold, reason: HIGH_RISK_HOLD }))._unsafeUnwrap();
    expect(again.id).toBe(first.id);
    const waived = { runId, factoryId, gate: 'regression_proof', outcome: 'waived' } as const;
    await recordGateOutcome({ ...waived, headSha: 'A', reason: 'reused' });
    await recordGateOutcome({ ...waived, headSha: 'A', reason: 'reused' });
    const rows = async () =>
      (await readGateOutcomes(factoryId, '1970-01-01'))
        ._unsafeUnwrap()
        .map((row) => `${row.gate} ${row.headSha} ${row.outcome} ${row.reason} ${row.state}`);
    expect(await rows()).toEqual([
      `risk A hold ${HIGH_RISK_HOLD} open`,
      'regression_proof A waived reused resolved',
    ]);

    // Another commit, another reason, and a hold after a person let it through are new decisions.
    await recordGateOutcome({ ...hold, headSha: 'B', reason: HIGH_RISK_HOLD });
    await recordGateOutcome({ ...waived, headSha: 'A', reason: 'carried' });
    await resolveGateOutcomes(runId, { kind: 'person', gates: ['risk'], sha: 'A' });
    await recordGateOutcome({ ...hold, reason: HIGH_RISK_HOLD });
    expect((await rows()).sort()).toEqual(
      [
        `risk A hold ${HIGH_RISK_HOLD} resolved`,
        `risk A hold ${HIGH_RISK_HOLD} open`,
        `risk B hold ${HIGH_RISK_HOLD} resolved`,
        'regression_proof A waived reused resolved',
        'regression_proof A waived carried resolved',
      ].sort(),
    );
  });

  test('deleting the run deletes its records', async () => {
    await recordGateOutcome({ runId, factoryId, gate: 'ci', outcome: 'fail', headSha: 'A' });
    const { factoryRuns } = await import('../../../db/schema.js');
    testDb.db.delete(factoryRuns).where(eq(factoryRuns.id, runId)).run();
    expect((await readGateOutcomes(factoryId, '1970-01-01'))._unsafeUnwrap()).toEqual([]);
  });

  test("a wait on other runs' files is one admission record, resolved when the run is admitted", async () => {
    const repo = createFactoryRunsRepository();
    const waiting = (
      await repo.start({ factoryId, issueNumber: 8, threadIds: [], state: 'triaging' })
    )._unsafeUnwrap();
    expect((await repo.holdForPaths(waiting.id, [7]))._unsafeUnwrap()).toBe(true);
    // The watcher sets the same reason again at its next poll: no second record.
    await repo.setWaitReason(waiting.id, { kind: 'paths-overlap', blockers: [7] });
    let admission = (await readGateOutcomes(factoryId, '1970-01-01'))
      ._unsafeUnwrap()
      .filter((row) => row.gate === 'admission');
    expect(admission).toEqual([
      expect.objectContaining({ runId: waiting.id, outcome: 'hold', state: 'open' }),
    ]);

    expect((await repo.admit(factoryId, waiting.id))._unsafeUnwrap()).toBe('admitted');
    admission = (await readGateOutcomes(factoryId, '1970-01-01'))
      ._unsafeUnwrap()
      .filter((row) => row.gate === 'admission');
    expect(admission).toEqual([
      expect.objectContaining({ state: 'resolved', resolvedBy: 'automatic' }),
    ]);
  });

  test('a member approving the held commit resolves risk and merge as a person, unchanged', async () => {
    const repo = createFactoryRunsRepository();
    const held = (
      await repo.start({ factoryId, issueNumber: 9, threadIds: [], state: 'waiting_human' })
    )._unsafeUnwrap();
    await repo.update(held.id, { failureReason: HIGH_RISK_HOLD });
    const sha = 'a'.repeat(40);
    await recordGateOutcome({
      runId: held.id,
      factoryId,
      gate: 'risk',
      outcome: 'hold',
      headSha: sha,
    });
    await recordGateOutcome({
      runId: held.id,
      factoryId,
      gate: 'merge',
      outcome: 'hold',
      headSha: sha,
    });

    const approved = await repo.approveMerge(held.id, {
      sha,
      userId: 'alice',
      at: new Date().toISOString(),
    });
    expect(approved._unsafeUnwrap()).toBe(true);
    const rows = (await readGateOutcomes(factoryId, '1970-01-01'))
      ._unsafeUnwrap()
      .filter((row) => row.runId === held.id);
    expect(rows.map((row) => [row.gate, row.resolvedBy, row.carriedSha === row.headSha])).toEqual([
      ['risk', 'person', true],
      ['merge', 'person', true],
    ]);
  });

  test('a run merged outside the factory resolves what still held it', async () => {
    const repo = createFactoryRunsRepository();
    const parked = (
      await repo.start({ factoryId, issueNumber: 10, threadIds: [], state: 'waiting_human' })
    )._unsafeUnwrap();
    await recordGateOutcome({
      runId: parked.id,
      factoryId,
      gate: 'review',
      outcome: 'fail',
      headSha: 'A',
    });
    expect((await repo.closeParked(parked.id, 'merged'))._unsafeUnwrap()).toBe(true);
    const [review] = (await readGateOutcomes(factoryId, '1970-01-01'))
      ._unsafeUnwrap()
      .filter((row) => row.runId === parked.id);
    expect(review).toMatchObject({ state: 'resolved', resolvedBy: 'automatic' });
  });

  test('a write the database refuses is an error, never a throw', async () => {
    const result = await recordGateOutcome({
      runId: 'no-such-run',
      factoryId,
      gate: 'ci',
      outcome: 'pass',
    });
    expect(result.isErr()).toBe(true);
    // What every gate site calls: it logs and goes on, so the step's result never changes.
    expect(
      await noteGateOutcome({ runId: 'no-such-run', factoryId, gate: 'ci', outcome: 'fail' }),
    ).toBeUndefined();
    expect(await noteGateResolution('no-such-run', { kind: 'merged', sha: null })).toBeUndefined();
  });
});
