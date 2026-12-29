/** The stored runs: one working per thread, one driver per run, one end. */
import { beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import {
  abandonedRuns,
  deleteRunsEndedBefore,
  endRun,
  getRun,
  holdsRun,
  insertRun,
  listRuns,
  releaseRun,
  reopenRun,
  takeRun,
  updateHeldRun,
  workingRunOf,
} from '../../../services/workflow-runs/run-store.js';
import { installRunDb, newRun } from './run-fixtures.js';

let db: Awaited<ReturnType<typeof installRunDb>>;
const lease = { owner: 'server-a', expiresAt: 1_000 };
const a = { runId: 'r1', owner: 'server-a' };
const b = { runId: 'r1', owner: 'server-b' };

beforeEach(async () => {
  db = await installRunDb();
});

describe('one working run per thread', () => {
  test('the second is refused, by the database too', async () => {
    expect(await insertRun(newRun('r1'), lease)).toBe(true);
    expect(await insertRun(newRun('r2'), lease)).toBe(false);
    expect((await workingRunOf('t1'))?.id).toBe('r1');
    expect(() =>
      db.run(sql`
        INSERT INTO workflow_runs (id, user_id, project_id, thread_id, workflow_name, definition, digest, inputs, status, source, created_at)
        VALUES ('r2', 'alice', 'p1', 't1', 'w', '{}', 'd', '{}', 'running', 'manual', 1)
      `),
    ).toThrow();
    expect(await insertRun(newRun('r3', { threadId: 't2' }), lease)).toBe(true);

    await endRun(a, 'completed', 5);
    expect(await insertRun(newRun('r2'), lease)).toBe(true);
  });

  test('a failed run does not work again beside another', async () => {
    await insertRun(newRun('r1'), lease);
    await endRun(a, 'failed', 5, 'boom');
    await insertRun(newRun('r2'), lease);
    await expect(reopenRun(a, 2_000)).rejects.toThrow();
    expect((await getRun('r1'))?.status).toBe('failed');
  });
});

describe('one driver per run', () => {
  beforeEach(() => insertRun(newRun('r1'), lease));

  test('a held run is not taken; an expired one is taken once', async () => {
    expect(await abandonedRuns(999)).toEqual([]);
    expect(await takeRun(b, 999, 3_000)).toBeUndefined();
    expect(await abandonedRuns(1_001)).toEqual(['r1']);
    const takes = await Promise.all([
      takeRun(b, 1_001, 3_000),
      takeRun({ runId: 'r1', owner: 'server-c' }, 1_001, 3_000),
    ]);
    expect(takes.filter(Boolean)).toHaveLength(1);
  });

  test('a driver that lost its run writes nothing', async () => {
    await takeRun(b, 1_001, 3_000);
    expect(await holdsRun(a)).toBe(false);
    expect(await updateHeldRun(a, { currentStep: 'x', leaseExpiresAt: 9_000 })).toBe(false);
    expect(await endRun(a, 'completed', 5)).toBe(false);
    await releaseRun(a);
    expect(await getRun('r1')).toMatchObject({
      status: 'running',
      currentStep: null,
      leaseOwner: 'server-b',
      leaseExpiresAt: 3_000,
    });
  });

  test('a released run is taken at once', async () => {
    await releaseRun(a);
    expect((await takeRun(b, 1, 3_000))?.leaseOwner).toBe('server-b');
  });
});

describe('ends', () => {
  beforeEach(() => insertRun(newRun('r1'), lease));

  test('a cancel and the end of the run leave one state', async () => {
    const ends = await Promise.all([
      endRun({ runId: 'r1' }, 'cancelled', 5),
      endRun(a, 'completed', 5),
    ]);
    expect(ends.filter(Boolean)).toHaveLength(1);
    expect(await updateHeldRun(a, { currentStep: 'late' })).toBe(false);
  });

  test('only a failed run is reopened, without its old end', async () => {
    expect(await reopenRun(b, 2_000)).toBeUndefined();
    await endRun(a, 'failed', 5, 'boom');
    expect(await getRun('r1')).toMatchObject({ error: 'boom', endedAt: 5, leaseOwner: null });
    expect(await reopenRun(b, 2_000)).toMatchObject({
      status: 'running',
      error: null,
      endedAt: null,
      leaseOwner: 'server-b',
    });
    await endRun({ runId: 'r1' }, 'cancelled', 6);
    expect(await reopenRun(b, 2_000)).toBeUndefined();
  });

  test('old ended runs go, a working one stays however old', async () => {
    await insertRun(newRun('r2', { threadId: 't2' }), lease);
    await endRun({ runId: 'r2' }, 'cancelled', 50);
    expect(await deleteRunsEndedBefore(50)).toBe(0);
    expect(await deleteRunsEndedBefore(51)).toBe(1);
    expect((await listRuns('p1', 'alice')).map((run) => run.id)).toEqual(['r1']);
  });
});

test('a list holds the runs of its user, newest first', async () => {
  await insertRun(newRun('r1', { createdAt: 1 }), lease);
  await insertRun(newRun('r2', { createdAt: 2, threadId: 't2' }), lease);
  expect((await listRuns('p1', 'alice')).map((run) => run.id)).toEqual(['r2', 'r1']);
  expect(await listRuns('p1', 'bob')).toEqual([]);
});

test('runs go with their thread', async () => {
  await insertRun(newRun('r1'), lease);
  db.run(sql`DELETE FROM threads WHERE id = 't1'`);
  expect(await getRun('r1')).toBeUndefined();
});
