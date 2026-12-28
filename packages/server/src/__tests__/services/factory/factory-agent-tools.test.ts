/**
 * The factory tools an agent has (openspec factory-agent-tools): where they
 * are refused, that they act as the thread's owner on that owner's factory
 * only, and that asking for an approval never gives one. Real test DB; the
 * board's control is a fake that records what it was asked.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import {
  createFactoryAgentTools,
  factoryToolAccess,
  isAgentRunControl,
  type FactoryToolAction,
  type ToolThread,
} from '../../../services/factory/engine/factory-agent-tools.js';
import { createFactoryApprovalRequestsRepository } from '../../../services/factory/engine/factory-approval-requests.js';
import { createFactoryGatesRepository } from '../../../services/factory/gates/index.js';
import {
  createFactoryRunsRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { OWN_LINEAGE } from '../../../services/thread-lineage.js';
import { createTestDb, seedProject, seedProjectMember } from '../../helpers/test-db.js';

const thread = (over: Partial<ToolThread> = {}): ToolThread => ({
  id: 't1',
  userId: 'alice',
  projectId: 'p1',
  isScratch: false,
  readOnly: false,
  runtime: 'local',
  source: 'web',
  lineage: OWN_LINEAGE,
  ...over,
});
const facts = { runnerOwnerId: 'alice', sandboxRunner: false, steerShared: false };
const ALL: FactoryToolAction[] = ['list', 'retry', 'stop', 'request-approval', 'send'];

describe('factoryToolAccess', () => {
  test("allows every tool in the owner's own project thread", () => {
    for (const action of ALL) expect(factoryToolAccess(thread(), action, facts)).toBeNull();
  });

  test('refuses every tool in a sandbox, read-only, scratch or factory thread', () => {
    const refusedThreads = [
      thread({ runtime: 'sandbox' }),
      thread({ readOnly: true }),
      thread({ isScratch: true, projectId: null }),
      thread({ source: 'factory' }),
      null,
    ];
    for (const refusedThread of refusedThreads) {
      for (const action of ALL) {
        expect(factoryToolAccess(refusedThread, action, facts)).toEqual(expect.any(String));
      }
    }
    // A sandbox runner is refused whatever the thread row says.
    expect(factoryToolAccess(thread(), 'list', { ...facts, sandboxRunner: true })).toContain(
      'sandbox',
    );
  });

  test('a thread an automation started, or one that came from it, reads the factory and nothing else', () => {
    const lineage = { ancestorIds: ['a'], sources: ['automation'], complete: true };
    for (const from of [
      thread({ source: 'automation' }),
      thread({ source: 'fork', lineage }),
      thread({ source: 'agent-spawn', lineage }),
    ]) {
      expect(factoryToolAccess(from, 'list', facts)).toBeNull();
      expect(factoryToolAccess(from, 'get', facts)).toBeNull();
      for (const action of ['retry', 'stop', 'request-approval', 'send'] as const) {
        expect(factoryToolAccess(from, action, facts)).toContain('automation');
      }
    }
  });

  test("another user's thread reads as not found", () => {
    expect(factoryToolAccess(thread({ userId: 'bob' }), 'list', facts)).toBe('Thread not found.');
  });

  test('a thread shared for steering can list and nothing else', () => {
    const shared = { ...facts, steerShared: true };
    expect(factoryToolAccess(thread(), 'list', shared)).toBeNull();
    for (const action of [
      'retry',
      'stop',
      'mark-done',
      'hold',
      'release',
      'close-replaced-pr',
      'request-approval',
      'send',
    ] as const) {
      expect(factoryToolAccess(thread(), action, shared)).toContain('shared for steering');
    }
  });
});

describe('factory agent tools', () => {
  let runs: ReturnType<typeof createFactoryRunsRepository>;
  let requests: ReturnType<typeof createFactoryApprovalRequestsRepository>;
  let F: { alice: string; bob: string; alice2: string };
  let world: {
    threads: Record<string, ToolThread>;
    steerShared: boolean;
    canSteer: boolean;
    factories: Record<string, string>;
    controls: Array<{
      action: string;
      userId: string;
      projectId: string;
      runId: string;
      threadId: string;
      reason?: string;
    }>;
    controlFails?: { status: number; message: string };
    sends: Array<{
      userId: string;
      projectId: string;
      issueNumbers: number[];
      flowName: string;
      threadId: string;
    }>;
    sendFails?: { status: number; message: string };
    defaultFlow: string;
    historyAsked: Array<{ userId: string; projectId: string; issueNumber: number }>;
  };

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
    runs = createFactoryRunsRepository();
    requests = createFactoryApprovalRequestsRepository();
    seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/repo-1' });
    seedProject(testDb.db, { id: 'p2', userId: 'alice', path: '/repo-2' });
    seedProjectMember(testDb.db, { projectId: 'p1', userId: 'bob', role: 'member' });
    const settings = createFactorySettingsService();
    const factoryOf = async (userId: string, projectId: string) => {
      (await settings.save(userId, projectId, { enabled: false }))._unsafeUnwrap();
      return (await settings.factoryId(userId, projectId))._unsafeUnwrap()!;
    };
    F = {
      alice: await factoryOf('alice', 'p1'),
      bob: await factoryOf('bob', 'p1'),
      alice2: await factoryOf('alice', 'p2'),
    };
    world = {
      threads: { t1: thread(), 't-other': thread({ id: 't-other', projectId: 'p2' }) },
      steerShared: false,
      canSteer: true,
      factories: { 'alice:p1': F.alice, 'bob:p1': F.bob, 'alice:p2': F.alice2 },
      controls: [],
      sends: [],
      defaultFlow: 'issue-to-merge',
      historyAsked: [],
    };
  });

  const tools = () =>
    createFactoryAgentTools({
      loadThread: async (id) => world.threads[id] ?? null,
      hasSteerShare: async () => world.steerShared,
      sandboxThreadOfRunner: async () => null,
      canSteer: async () => world.canSteer,
      factoryId: (userId, projectId) => okAsync(world.factories[`${userId}:${projectId}`] ?? null),
      runs,
      requests,
      runHistory: async (userId, projectId, issueNumber) => {
        world.historyAsked.push({ userId, projectId, issueNumber });
        return [
          {
            kind: 'factory.stop',
            title: 'Stopped the factory run for #7\n(asked by an agent)',
            status: 'succeeded',
            origin: 'implicit',
            threadId: 't-agent',
            at: '2026-11-26T01:51:52.037Z',
            error: null,
          },
        ];
      },
      control: (action, userId, projectId, runId, threadId, reason) => {
        world.controls.push({
          action,
          userId,
          projectId,
          runId,
          threadId,
          ...(reason !== undefined && { reason }),
        });
        if (world.controlFails) return errAsync(world.controlFails);
        return runs
          .get(runId)
          .mapErr(() => ({ status: 500, message: 'storage' }))
          .map((run) => run!);
      },
      send: (userId, projectId, input, threadId) => {
        world.sends.push({ userId, projectId, ...input, threadId });
        if (world.sendFails) return errAsync(world.sendFails);
        return okAsync({
          accepted: input.issueNumbers.filter((n) => n !== 99),
          refused: input.issueNumbers
            .filter((n) => n === 99)
            .map((issue) => ({
              issue,
              reason: 'closed' as const,
              message: `#${issue} is closed.`,
            })),
        });
      },
      defaultFlow: (userId, projectId) =>
        okAsync(world.factories[`${userId}:${projectId}`] ? world.defaultFlow : null),
    });

  const from = (threadId = 't1') => ({ threadId, runnerId: 'laptop', runnerOwnerId: 'alice' });
  const A = 'a'.repeat(40);

  async function seedRun(
    factoryId: string,
    issueNumber: number,
    state: FactoryRunView['state'],
    held?: string,
  ): Promise<FactoryRunView> {
    const run = (await runs.start({ factoryId, issueNumber, state }))._unsafeUnwrap();
    if (held) {
      await runs.update(run.id, {
        failureReason: 'high risk',
        risk: {
          headSha: held,
          level: 'high',
          reasons: ['touches\na migration'],
          changedLines: 900,
          paths: [],
        },
      });
    }
    return (await runs.get(run.id))._unsafeUnwrap()!;
  }

  test("lists the owner's runs of the thread's project, and nobody else's", async () => {
    const mine = await seedRun(F.alice, 7, 'waiting_human', A);
    await seedRun(F.bob, 8, 'working');
    await seedRun(F.alice2, 9, 'working');

    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.factory).toBe(true);
    expect(listed.runs.map((run) => run.issueNumber)).toEqual([7]);
    expect(listed.runs[0]).toMatchObject({
      id: mine.id,
      state: 'waiting_human',
      awaitsApproval: true,
      approvedSha: null,
      approvalRequest: null,
      // One line, whatever the stored text holds.
      risk: { level: 'high', headSha: A, reasons: ['touches a migration'] },
    });
  });

  // openspec factory-merge-fewer-bounces, D2: asked again after the member approved another commit.
  test('a run held again says what changed since the approved commit', async () => {
    const approved = 'e'.repeat(40);
    const run = await seedRun(F.alice, 7, 'waiting_human', A);
    await runs.approveMerge(run.id, { sha: approved, userId: 'alice', at: 'now' });
    await runs.noteApprovalGap(run.id, approved, {
      to: A,
      at: 'later',
      lines: 8,
      files: ['src/new.ts'],
      moreFiles: 0,
      newFiles: ['src/new.ts'],
      newRiskKeys: [],
      reason: 'the change now touches src/new.ts, which the approved commit did not',
    });

    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.runs[0]).toMatchObject({
      awaitsApproval: true,
      approvedSha: approved,
      sinceApproval: {
        approvedSha: approved,
        lines: 8,
        files: ['src/new.ts'],
        moreFiles: 0,
        newFiles: ['src/new.ts'],
        newRiskKeys: [],
      },
    });
  });

  // openspec factory-run-vocabulary: the agent gets the controls the board would show.
  test('a high-risk hold offers the agent no retry, and no approval either', async () => {
    await seedRun(F.alice, 7, 'waiting_human', A);
    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.runs[0]).toMatchObject({ reasonKind: 'high-risk', controls: ['stop', 'hold'] });
  });

  test('a run that ended with no change is listed among the ended runs, a failed one stays open', async () => {
    const noChange = await seedRun(F.alice, 7, 'no_change');
    const failed = await seedRun(F.alice, 8, 'failed');
    const working = await seedRun(F.alice, 9, 'working');
    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    // Open runs first, then the settled ones.
    const ids = listed.runs.map((run) => run.id);
    expect(new Set(ids.slice(0, 2))).toEqual(new Set([working.id, failed.id]));
    expect(ids[2]).toBe(noChange.id);
    expect(listed.runs.find((run) => run.id === noChange.id)?.controls).toEqual([
      'retry',
      'mark-done',
      'hold',
    ]);
  });

  test('a first hold has no difference to show', async () => {
    await seedRun(F.alice, 7, 'waiting_human', A);
    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.runs[0]?.sinceApproval).toBeNull();
  });

  test('answers that there is no factory instead of failing', async () => {
    world.factories = {};
    expect((await tools().listRuns(from()))._unsafeUnwrap()).toEqual({ factory: false, runs: [] });
  });

  test('retries as the thread owner, through the board control, naming the thread', async () => {
    const run = await seedRun(F.alice, 7, 'failed');
    const retried = await tools().controlRun(from(), 'retry', run.id);
    expect(retried.isOk()).toBe(true);
    expect(world.controls).toEqual([
      { action: 'retry', userId: 'alice', projectId: 'p1', runId: run.id, threadId: 't1' },
    ]);
  });

  test('marks a run done as the thread owner, through the board control', async () => {
    const run = await seedRun(F.alice, 7, 'stopped');
    const marked = await tools().controlRun(from(), 'mark-done', run.id);
    expect(marked.isOk()).toBe(true);
    expect(world.controls).toEqual([
      { action: 'mark-done', userId: 'alice', projectId: 'p1', runId: run.id, threadId: 't1' },
    ]);
  });

  test('puts a run on hold with the reason it was given, and refuses one without', async () => {
    const run = await seedRun(F.alice, 7, 'failed');
    const missing = await tools().controlRun(from(), 'hold', run.id, '  ');
    expect(missing.isErr() && missing.error.kind).toBe('refused');
    expect(world.controls).toEqual([]);

    const held = await tools().controlRun(from(), 'hold', run.id, 'blocked upstream');
    expect(held.isOk()).toBe(true);
    expect(world.controls).toEqual([
      {
        action: 'hold',
        userId: 'alice',
        projectId: 'p1',
        runId: run.id,
        threadId: 't1',
        reason: 'blocked upstream',
      },
    ]);
  });

  // The data channel names a control, never a state; anything else is refused.
  test('only named controls are agent controls', () => {
    for (const control of ['retry', 'stop', 'mark-done', 'hold', 'release', 'close-replaced-pr']) {
      expect(isAgentRunControl(control)).toBe(true);
    }
    for (const other of ['done', 'merged', 'approve-merge', 'split', undefined]) {
      expect(isAgentRunControl(other)).toBe(false);
    }
  });

  // What an agent used to read from the server's database by hand (#532).
  test('reads one run in detail, with the controls applied to it', async () => {
    const run = await seedRun(F.alice, 7, 'stopped');
    await runs.update(run.id, {
      triage: {
        decision: 'needs_info',
        at: '2026-11-26T01:51:25Z',
        threadId: 't-triage',
        items: ['Which rules does\n#462 cover?'],
      },
    });
    const got = (await tools().getRun(from(), run.id))._unsafeUnwrap();
    expect(got).toMatchObject({
      id: run.id,
      issueNumber: 7,
      state: 'stopped',
      triage: { decision: 'needs_info', items: ['Which rules does #462 cover?'] },
      threads: [{ role: 'triage', threadId: 't-triage' }],
      history: [
        {
          kind: 'factory.stop',
          title: 'Stopped the factory run for #7 (asked by an agent)',
          origin: 'implicit',
          threadId: 't-agent',
        },
      ],
    });
    expect(world.historyAsked).toEqual([{ userId: 'alice', projectId: 'p1', issueNumber: 7 }]);
    expect(world.controls).toEqual([]);
  });

  // openspec factory-definition-and-measurement, 4.8: an agent sees an open gate, never answers it.
  test('reads the open gates of a run, with no control that answers them', async () => {
    const run = await seedRun(F.alice, 7, 'reviewing');
    const gates = createFactoryGatesRepository();
    (
      await gates.open({
        runId: run.id,
        stepId: 'confirm-schema',
        message: 'Approve the\nmigration?',
        headSha: 'a'.repeat(40),
      })
    )._unsafeUnwrap();
    const answered = (
      await gates.open({ runId: run.id, stepId: 'earlier', message: 'Done already' })
    )._unsafeUnwrap();
    (
      await gates.answer({
        gateId: answered.id,
        runId: run.id,
        decision: 'approved',
        userId: 'alice',
        currentHead: null,
      })
    )._unsafeUnwrap();
    await runs.update(run.id, { failureReason: 'waiting at gate confirm-schema: Approve?' });

    const got = (await tools().getRun(from(), run.id))._unsafeUnwrap();
    expect(got.openGates).toEqual([
      expect.objectContaining({
        stepId: 'confirm-schema',
        visit: '1',
        message: 'Approve the migration?',
        headSha: 'a'.repeat(40),
        expiresAt: null,
      }),
    ]);
    expect(got.reasonKind).toBe('gate');
    expect(got.controls).toEqual(['stop']);
    expect(isAgentRunControl('answer-gate')).toBe(false);
    expect(isAgentRunControl('approve')).toBe(false);
  });

  test('a run without gates reads none', async () => {
    const run = await seedRun(F.alice, 8, 'working');
    expect((await tools().getRun(from(), run.id))._unsafeUnwrap().openGates).toEqual([]);
  });

  test("a steer-shared thread may read a run; another factory's run is not found", async () => {
    world.steerShared = true;
    const mine = await seedRun(F.alice, 7, 'failed');
    expect((await tools().getRun(from(), mine.id)).isOk()).toBe(true);
    const bobs = await seedRun(F.bob, 8, 'failed');
    expect((await tools().getRun(from(), bobs.id))._unsafeUnwrapErr().kind).toBe('not-found');
  });

  test("passes the board's refusal on, and changes nothing", async () => {
    const run = await seedRun(F.alice, 7, 'working');
    world.controlFails = { status: 409, message: 'Only a failed run can be retried.' };
    const refused = await tools().controlRun(from(), 'retry', run.id);
    expect(refused._unsafeUnwrapErr()).toEqual({
      kind: 'conflict',
      message: 'Only a failed run can be retried.',
    });
  });

  test("a run of another project or another member's factory is not found", async () => {
    const bobs = await seedRun(F.bob, 8, 'failed');
    const elsewhere = await seedRun(F.alice2, 9, 'failed');
    for (const run of [bobs, elsewhere]) {
      const result = await tools().controlRun(from(), 'stop', run.id);
      expect(result._unsafeUnwrapErr().kind).toBe('not-found');
    }
    expect(world.controls).toEqual([]);
  });

  test('an owner who lost steer controls nothing', async () => {
    const run = await seedRun(F.alice, 7, 'failed');
    world.canSteer = false;
    expect((await tools().controlRun(from(), 'retry', run.id))._unsafeUnwrapErr().kind).toBe(
      'refused',
    );
    expect((await tools().requestApproval(from(), run.id))._unsafeUnwrapErr().kind).toBe('refused');
    expect(world.controls).toEqual([]);
  });

  test('a steer-shared thread lists, and is refused the rest', async () => {
    const run = await seedRun(F.alice, 7, 'waiting_human', A);
    world.steerShared = true;
    expect((await tools().listRuns(from())).isOk()).toBe(true);
    expect((await tools().controlRun(from(), 'stop', run.id))._unsafeUnwrapErr().kind).toBe(
      'refused',
    );
    expect((await tools().requestApproval(from(), run.id))._unsafeUnwrapErr().kind).toBe('refused');
    expect((await requests.pendingForRun(run.id))._unsafeUnwrap()).toBeNull();
  });

  test('asking for an approval makes one request and approves nothing', async () => {
    const run = await seedRun(F.alice, 7, 'waiting_human', A);
    const first = (await tools().requestApproval(from(), run.id))._unsafeUnwrap();
    expect(first).toMatchObject({ sha: A, state: 'pending', created: true });
    const again = (await tools().requestApproval(from(), run.id))._unsafeUnwrap();
    expect(again).toMatchObject({ requestId: first.requestId, created: false });

    // The run is exactly as it was: held, with no approval.
    expect((await runs.get(run.id))._unsafeUnwrap()).toMatchObject({
      state: 'waiting_human',
      mergeApproval: null,
    });
    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.runs[0].approvalRequest).toEqual({
      id: first.requestId,
      state: 'pending',
      kind: 'merge',
      sha: A,
      specRevision: null,
    });
  });

  test('a run that is not held gets no request', async () => {
    const working = await seedRun(F.alice, 7, 'working');
    const asked = await tools().requestApproval(from(), working.id);
    expect(asked._unsafeUnwrapErr().kind).toBe('conflict');
    expect((await requests.listForFactory(F.alice))._unsafeUnwrap()).toEqual([]);
  });

  test('the agent reads the outcome: a request expires when the held commit changes', async () => {
    const run = await seedRun(F.alice, 7, 'waiting_human', A);
    const asked = (await tools().requestApproval(from(), run.id))._unsafeUnwrap();
    const B = 'b'.repeat(40);
    await runs.update(run.id, {
      risk: { headSha: B, level: 'high', reasons: ['big'], changedLines: 901, paths: [] },
    });
    const listed = (await tools().listRuns(from()))._unsafeUnwrap();
    expect(listed.runs[0].approvalRequest).toEqual({
      id: asked.requestId,
      state: 'expired',
      kind: 'merge',
      sha: A,
      specRevision: null,
    });
  });

  describe('sending issues', () => {
    test("sends as the thread owner to the thread's project, with the factory's default flow", async () => {
      const sent = await tools().sendIssues(from(), { issueNumbers: [12, 99, 12] });
      expect(sent._unsafeUnwrap()).toEqual({
        accepted: [12],
        refused: [{ issue: 99, reason: 'closed', message: '#99 is closed.' }],
        flowName: 'issue-to-merge',
      });
      // Duplicates are sent once; the thread is named so the activity shows it.
      expect(world.sends).toEqual([
        {
          userId: 'alice',
          projectId: 'p1',
          issueNumbers: [12, 99],
          flowName: 'issue-to-merge',
          threadId: 't1',
        },
      ]);
    });

    test('uses the flow the agent names', async () => {
      await tools().sendIssues(from(), { issueNumbers: [3], flowName: 'issue-to-pr' });
      expect(world.sends[0]?.flowName).toBe('issue-to-pr');
    });

    test('refuses no issue, too many, a bad number or a bad flow name, and sends nothing', async () => {
      for (const input of [
        { issueNumbers: [] },
        { issueNumbers: Array.from({ length: 51 }, (_, i) => i + 1) },
        { issueNumbers: [0] },
        { issueNumbers: [1], flowName: '../etc' },
      ]) {
        const sent = await tools().sendIssues(from(), input);
        expect(sent._unsafeUnwrapErr().kind).toBe('refused');
      }
      expect(world.sends).toEqual([]);
    });

    test('an owner without a factory in the project gets a clear answer', async () => {
      delete world.factories['alice:p1'];
      const sent = await tools().sendIssues(from(), { issueNumbers: [3] });
      expect(sent._unsafeUnwrapErr()).toEqual({
        kind: 'not-found',
        message: expect.stringContaining('no issue factory'),
      });
      expect(world.sends).toEqual([]);
    });

    test('a steer-shared thread or an owner who lost steer sends nothing', async () => {
      world.steerShared = true;
      expect(
        (await tools().sendIssues(from(), { issueNumbers: [3] }))._unsafeUnwrapErr().kind,
      ).toBe('refused');
      world.steerShared = false;
      world.canSteer = false;
      expect(
        (await tools().sendIssues(from(), { issueNumbers: [3] }))._unsafeUnwrapErr().kind,
      ).toBe('refused');
      expect(world.sends).toEqual([]);
    });

    test("passes the send's refusal on", async () => {
      world.sendFails = { status: 409, message: 'The factory is paused.' };
      const sent = await tools().sendIssues(from(), { issueNumbers: [3] });
      expect(sent._unsafeUnwrapErr()).toEqual({
        kind: 'conflict',
        message: 'The factory is paused.',
      });
    });
  });
});
