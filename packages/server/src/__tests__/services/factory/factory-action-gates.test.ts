/**
 * Tests for `createApprovalGateHandler` (openspec
 * factory-definition-and-measurement, tasks 4.3, 4.4, 4.6).
 */

import { beforeEach, describe, expect, test } from 'bun:test';

import { ApprovalTimeoutError } from '@funny/workflows/compiler';

import { createApprovalGateHandler } from '../../../services/factory/engine/factory-action-provider/gates.js';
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
      await gates.answer({ gateId: open.id, runId, decision: 'approved', userId: 'alice' })
    )._unsafeUnwrap();
    await pending;
    expect(notes).toEqual(['waiting at gate confirm: Go on?', null]);
  });

  test('throws ApprovalTimeoutError when the gate expires', async () => {
    const gates = createFactoryGatesRepository();
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const controller = new AbortController();
    const handler = createApprovalGateHandler(
      {
        scope: { runId, factoryId } as never,
        signal: controller.signal,
      },
      {
        gates,
        pollIntervalMs: 10,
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
  });
});
