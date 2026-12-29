/**
 * Declared gates (`factory_gate_answers`) store & validation tests (openspec
 * factory-definition-and-measurement, tasks 4.1, 4.2, 4.7).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { parseWorkflowYaml } from '@funny/workflows';

import { validateFactoryFlow } from '../../../services/factory/flow/factory-flow-validation.js';
import { createFactoryGatesRepository } from '../../../services/factory/gates/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let nowMs = Date.parse('2026-12-10T12:00:00.000Z');

describe('factory_gate_answers store', () => {
  let runId = '';

  beforeEach(async () => {
    nowMs = Date.parse('2026-12-10T12:00:00.000Z');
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
    const now = new Date(nowMs).toISOString();
    testDb.db
      .insert(testDb.schema.factorySettings)
      .values({
        id: 'f1',
        projectId: 'p1',
        userId: 'alice',
        enabled: 1,
        createdAt: now,
        updatedAt: now,
      } as typeof testDb.schema.factorySettings.$inferInsert)
      .run();
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId: 'f1', issueNumber: 1, threadIds: [], state: 'working' })
    )._unsafeUnwrap();
    runId = run.id;
  });

  test('opens idempotently and settles exactly one of two concurrent answers', async () => {
    const repo = createFactoryGatesRepository({ now: () => new Date(nowMs) });
    const opened = (
      await repo.open({
        runId,
        stepId: 'confirm-migrations',
        message: 'Confirm schema migration',
        headSha: 'abc1234567890',
      })
    )._unsafeUnwrap();
    const openedAgain = (
      await repo.open({
        runId,
        stepId: 'confirm-migrations',
        message: 'Confirm schema migration',
        headSha: 'abc1234567890',
      })
    )._unsafeUnwrap();
    expect(openedAgain.id).toBe(opened.id);

    const [first, second] = await Promise.all([
      repo.answer({
        gateId: opened.id,
        runId,
        decision: 'approved',
        userId: 'alice',
        comment: 'looks good',
        expectedSha: 'abc1234567890',
        currentHead: 'abc1234567890',
      }),
      repo.answer({
        gateId: opened.id,
        runId,
        decision: 'rejected',
        userId: 'bob',
        comment: 'wait',
        expectedSha: 'abc1234567890',
        currentHead: 'abc1234567890',
      }),
    ]);

    const okCount = [first, second].filter((r) => r.isOk()).length;
    const errCount = [first, second].filter((r) => r.isErr()).length;
    expect(okCount).toBe(1);
    expect(errCount).toBe(1);
    const failed = first.isErr() ? first.error : second._unsafeUnwrapErr();
    expect(failed.kind).toBe('already-answered');
  });

  test('refuses an answer when the pull request head commit moved', async () => {
    const repo = createFactoryGatesRepository({ now: () => new Date(nowMs) });
    const gate = (
      await repo.open({
        runId,
        stepId: 'gate-1',
        message: 'Check diff',
        headSha: 'newsha1234567',
      })
    )._unsafeUnwrap();

    const answer = await repo.answer({
      gateId: gate.id,
      runId,
      decision: 'approved',
      userId: 'alice',
      expectedSha: 'oldsha0000000',
      currentHead: 'oldsha0000000',
    });
    expect(answer.isErr()).toBe(true);
    expect(answer._unsafeUnwrapErr().kind).toBe('head-moved');
  });

  test('an approval holds only for the commit the pull request is at now', async () => {
    const repo = createFactoryGatesRepository({ now: () => new Date(nowMs) });
    const gate = (
      await repo.open({ runId, stepId: 'gate-2', message: 'Check diff', headSha: 'commit-a' })
    )._unsafeUnwrap();
    const approve = (expectedSha: string, currentHead: string | null) =>
      repo.answer({
        gateId: gate.id,
        runId,
        decision: 'approved',
        userId: 'alice',
        expectedSha,
        currentHead,
      });

    expect((await approve('commit-a', null))._unsafeUnwrapErr().kind).toBe('head-unknown');
    expect((await approve('commit-a', 'commit-b'))._unsafeUnwrapErr()).toMatchObject({
      kind: 'head-moved',
      currentSha: 'commit-b',
    });
    // Still open, now for the new commit: what was seen before does not answer it.
    expect((await repo.get(gate.id))._unsafeUnwrap()).toMatchObject({
      state: 'open',
      headSha: 'commit-b',
    });
    expect((await approve('commit-a', 'commit-b')).isErr()).toBe(true);
    expect((await approve('commit-b', 'commit-b'))._unsafeUnwrap().state).toBe('approved');
  });

  test('a rejection needs no answer from the host', async () => {
    const repo = createFactoryGatesRepository({ now: () => new Date(nowMs) });
    const gate = (
      await repo.open({ runId, stepId: 'gate-3', message: 'Check diff', headSha: 'commit-a' })
    )._unsafeUnwrap();
    const rejected = await repo.answer({
      gateId: gate.id,
      runId,
      decision: 'rejected',
      userId: 'alice',
      expectedSha: 'commit-a',
      currentHead: null,
    });
    expect(rejected._unsafeUnwrap().state).toBe('rejected');
  });

  test('closes unanswered gates at expiresAt using a fake clock', async () => {
    const repo = createFactoryGatesRepository({ now: () => new Date(nowMs) });
    const oneDayMs = 24 * 60 * 60 * 1000;
    const gate = (
      await repo.open({
        runId,
        stepId: 'timed-gate',
        message: 'Approve within 24h',
        expiresAt: new Date(nowMs + oneDayMs).toISOString(),
      })
    )._unsafeUnwrap();

    // Before expiry: nothing expires.
    const before = (await repo.expireDue(new Date(nowMs + oneDayMs - 1000)))._unsafeUnwrap();
    expect(before).toHaveLength(0);

    // After expiry: gate moves open -> timed_out.
    const after = (await repo.expireDue(new Date(nowMs + oneDayMs + 1000)))._unsafeUnwrap();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(gate.id);
    expect(after[0]?.state).toBe('timed_out');
  });
});

describe('approval gate flow validation', () => {
  test('refuses an approval step placed after merge and a free-text when condition', () => {
    const yaml = `
name: gated-flow
description: Flow with a late approval gate
nodes:
  - id: implement
    spawn_agent:
      prompt: "Implement"
  - id: merge
    depends_on: [implement]
    merge:
      method: squash
  - id: late-gate
    depends_on: [merge]
    approval:
      message: "Please confirm"
`;
    const parsed = parseWorkflowYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Simulate a free-text `when` reaching factory validation.
    const lateGate = parsed.workflow.nodes.find((n) => n.id === 'late-gate')!;
    lateGate.when = 'the change looks risky';
    const problems = validateFactoryFlow(parsed.workflow);
    expect(problems.some((p) => p.step === 'late-gate' && p.field === 'approval')).toBe(true);
    expect(problems.some((p) => p.step === 'late-gate' && p.field === 'when')).toBe(true);
  });

  test('accepts a valid approval step before merge with a deterministic when condition', () => {
    const yaml = `
name: valid-gated-flow
description: Flow with a valid approval gate before merge
nodes:
  - id: implement
    spawn_agent:
      prompt: "Implement"
  - id: confirm-change
    depends_on: [implement]
    when: 'implement.ok = true'
    approval:
      message: "Confirm this change before merge"
  - id: merge
    depends_on: [confirm-change]
    merge:
      method: squash
`;
    const parsed = parseWorkflowYaml(yaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const problems = validateFactoryFlow(parsed.workflow);
    expect(problems.filter((p) => p.step === 'confirm-change')).toEqual([]);

    const gate = parsed.workflow.nodes.find((n) => n.id === 'confirm-change')!;
    gate.approval!.on_reject = { prompt: 'Undo it' };
    expect(validateFactoryFlow(parsed.workflow)).toContainEqual(
      expect.objectContaining({ step: 'confirm-change', field: 'approval.on_reject' }),
    );
  });
});
