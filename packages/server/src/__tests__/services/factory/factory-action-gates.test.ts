/**
 * Tests for `createApprovalGateHandler` (openspec
 * factory-definition-and-measurement, tasks 4.3, 4.4, 4.6).
 */

import { beforeEach, describe, expect, test } from 'bun:test';

import { ApprovalTimeoutError } from '@funny/workflows/compiler';

import { createApprovalGateHandler } from '../../../services/factory/engine/factory-action-provider/gates.js';
import { prompted } from '../../../services/factory/engine/factory-action-provider/shared.js';
import { createFactoryGatesRepository } from '../../../services/factory/gates/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

describe('createApprovalGateHandler', () => {
  let runId = '';
  const factoryId = 'f-gates-1';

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
    seedProject(testDb.db, { id: 'p-gates', userId: 'alice' });
    const now = '2026-01-01T00:00:00.000Z';
    testDb.db
      .insert(testDb.schema.factorySettings)
      .values({
        id: factoryId,
        projectId: 'p-gates',
        userId: 'alice',
        enabled: 1,
        createdAt: now,
        updatedAt: now,
      } as typeof testDb.schema.factorySettings.$inferInsert)
      .run();
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId, issueNumber: 7, threadIds: [], state: 'working' })
    )._unsafeUnwrap();
    runId = run.id;
  });

  test('opens a gate, waits for a member to approve, and returns decision + comment', async () => {
    const gates = createFactoryGatesRepository();
    const controller = new AbortController();
    const handler = createApprovalGateHandler(
      {
        scope: { runId, factoryId } as never,
        signal: controller.signal,
      },
      {
        gates,
        getHeadSha: async () => 'a'.repeat(40),
        pollIntervalMs: 10,
      },
    );

    const pending = handler.requestApproval({
      gateId: 'confirm-migrations',
      message: 'Approve schema migration?',
      captureResponse: true,
    });

    await Bun.sleep(25);
    const open = (await gates.listForRun(runId))._unsafeUnwrap();
    expect(open.length).toBe(1);
    expect(open[0].headSha).toBe('a'.repeat(40));

    (
      await gates.answer({
        gateId: open[0].id,
        runId,
        decision: 'approved',
        comment: 'Looks safe',
        userId: 'alice',
        expectedSha: 'a'.repeat(40),
        currentHead: 'a'.repeat(40),
      })
    )._unsafeUnwrap();

    const decision = await pending;
    expect(decision).toEqual({ decision: 'approve', comment: 'Looks safe' });
  });

  test('the run shows the open gate as its reason while it waits, and none once answered', async () => {
    const gates = createFactoryGatesRepository();
    const notes: (string | null)[] = [];
    const handler = createApprovalGateHandler(
      { scope: { runId, factoryId } as never, signal: new AbortController().signal },
      { gates, pollIntervalMs: 10, note: async (reason) => void notes.push(reason) },
    );
    const pending = handler.requestApproval({ gateId: 'confirm', message: 'Go on?' });
    await Bun.sleep(25);
    expect(notes).toEqual(['waiting at gate confirm: Go on?']);
    const [open] = (await gates.listForRun(runId))._unsafeUnwrap();
    (
      await gates.answer({
        gateId: open.id,
        runId,
        decision: 'approved',
        userId: 'alice',
        currentHead: null,
      })
    )._unsafeUnwrap();
    await pending;
    expect(notes).toEqual(['waiting at gate confirm: Go on?', null]);
  });

  test('throws ApprovalTimeoutError when the gate expires', async () => {
    const gates = createFactoryGatesRepository();
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const parkedOnTimeout: string[] = [];
    const controller = new AbortController();
    const handler = createApprovalGateHandler(
      {
        scope: { runId, factoryId } as never,
        signal: controller.signal,
      },
      {
        gates,
        pollIntervalMs: 10,
        park: async (reason) => void parkedOnTimeout.push(reason),
        now: () => {
          clock += 10_000;
          return clock;
        },
      },
    );

    await expect(
      handler.requestApproval({
        gateId: 'timed-gate',
        message: 'Confirm before timeout',
        timeoutMs: 1_000,
      }),
    ).rejects.toBeInstanceOf(ApprovalTimeoutError);
    expect(parkedOnTimeout).toEqual(['gate timed-gate timed out']);
  });

  /** A handler that records what it writes to the run, and the gate answered with `decision`. */
  async function answeredWith(
    decision: 'approved' | 'rejected',
    rejectionRouted?: (comment: string | null) => Promise<boolean>,
  ) {
    const gates = createFactoryGatesRepository();
    const notes: (string | null)[] = [];
    const parked: string[] = [];
    const handler = createApprovalGateHandler(
      { scope: { runId, factoryId } as never, signal: new AbortController().signal },
      {
        gates,
        pollIntervalMs: 10,
        note: async (reason) => void notes.push(reason),
        park: async (reason) => void parked.push(reason),
      },
    );
    const pending = handler.requestApproval({
      gateId: 'confirm',
      message: 'Go on?',
      rejectionRouted,
    });
    await Bun.sleep(25);
    const [open] = (await gates.listForRun(runId))._unsafeUnwrap();
    (
      await gates.answer({
        gateId: open.id,
        runId,
        decision,
        userId: 'alice',
        comment: 'Keep the old column',
        currentHead: null,
      })
    )._unsafeUnwrap();
    return { decision: await pending, notes, parked };
  }

  test('a rejection no later step handles parks the run with the member’s comment', async () => {
    const { decision, parked } = await answeredWith('rejected', async () => false);
    expect(decision).toEqual({ decision: 'reject', reason: 'Keep the old column' });
    expect(parked).toEqual(['gate confirm rejected: Keep the old column']);
  });

  test('a rejection a later step handles does not park the run, and clears the gate reason', async () => {
    const asked: (string | null)[] = [];
    const { decision, notes, parked } = await answeredWith('rejected', async (comment) => {
      asked.push(comment);
      return true;
    });
    expect(decision).toEqual({ decision: 'reject', reason: 'Keep the old column' });
    expect(asked).toEqual(['Keep the old column']);
    expect(parked).toEqual([]);
    expect(notes.at(-1)).toBeNull();
  });

  test('a loop back to the gate opens a new answer for its visit', async () => {
    const gates = createFactoryGatesRepository();
    (await gates.open({ runId, stepId: 'confirm', visit: '1', message: 'Go on?' }))._unsafeUnwrap();
    const controller = new AbortController();
    const handler = createApprovalGateHandler(
      { scope: { runId, factoryId } as never, signal: controller.signal },
      { gates, pollIntervalMs: 10 },
    );
    const pending = handler.requestApproval({ gateId: 'confirm', message: 'Go on?', visit: 2 });
    await Bun.sleep(25);
    const visits = (await gates.listForRun(runId))._unsafeUnwrap().map((gate) => gate.visit);
    expect(visits.sort()).toEqual(['1', '2']);
    controller.abort();
    await pending;
  });
});

describe('the prompt of a step that handles a rejected gate', () => {
  test('carries the member’s comment as their request', () => {
    const prompt = prompted({
      prompt: 'Fix the migration.',
      cwd: '',
      memberRequests: [{ gateId: 'confirm', text: 'Keep the old column' }],
    });
    expect(prompt).toBe(
      'Fix the migration.\n\nA member of the project rejected the gate `confirm` and asked for this:\nKeep the old column',
    );
  });

  test('is the step’s own without one', () => {
    expect(prompted({ prompt: 'Fix it.', cwd: '' })).toBe('Fix it.');
  });
});
