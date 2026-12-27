/**
 * A factory agent step's wait on its thread: the terminal signal wakes it
 * without waiting for the poll, a missing or stale thread fails the step, and a
 * stopped run ends the wait.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { AUTO_RESUME_MESSAGE_AUTHOR } from '@funny/shared';
import { err, ok, type Result } from 'neverthrow';

import {
  createThreadWaits,
  FACTORY_RESUME_PROMPT,
  isWaitingOn,
  RUNNER_CRASH_LOOP_REASON,
  signalThreadTerminal,
  threadFailureReason,
  WAKE_GRACE_MS,
  type InterruptionHistory,
  type InterruptionHooks,
  type ThreadActivity,
  type ThreadRecord,
  type WaitAfter,
  type WakeSource,
} from '../../../services/factory/engine/factory-thread-waits.js';
import {
  createTestDb,
  seedMessage,
  seedMessageQueue,
  seedProject,
  seedThread,
  seedThreadEvent,
} from '../../helpers/test-db.js';

const created = new Date(0).toISOString();
const NO_RESUMES: InterruptionHistory = { resumesSinceProgress: 0, lastResumeAt: null };

/** The thread row a wait reads, swapped by the test. */
interface RecordSlot {
  current: ThreadRecord | null;
}

function waitsOver(
  record: { current: ThreadRecord | null },
  now = () => 0,
  wakes: { current: WakeSource[] } = { current: [] },
  pendingInput: { current: boolean } = { current: false },
  failure: { current: string | null } = { current: null },
) {
  return createThreadWaits({
    readThread: async () => record.current,
    readWakeSources: async () => wakes.current,
    readPendingInput: async () => pendingInput.current,
    readInterruptions: async () => NO_RESUMES,
    readOutput: async () => 'summary',
    readFailure: async () => failure.current,
    // A poll that never elapses on its own: only a signal or a stop wakes it.
    sleep: (_ms, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error())),
      ),
    now,
  });
}

describe('factory thread waits', () => {
  test('the terminal signal resumes the step with the persisted status', async () => {
    const record: RecordSlot = { current: { status: 'running', createdAt: created } };
    const wait = waitsOver(record)('t1', new AbortController().signal);
    await Bun.sleep(1);
    expect(isWaitingOn('t1')).toBe(true);

    record.current = { status: 'completed', createdAt: created };
    signalThreadTerminal('t1');

    expect(await wait).toEqual({ status: 'completed', output: 'summary' });
    expect(isWaitingOn('t1')).toBe(false);
  });

  test("a failed thread's step says why its turn failed", async () => {
    // Run #594 (2026-12-14) hit the usage limit; its failure only said "The agent thread ended failed."
    const limit = "You've hit your 5-hour limit · resets 3:20am (America/Mexico_City)";
    const failed: RecordSlot = { current: { status: 'failed', createdAt: created } };
    const wait = (failure: string | null) =>
      waitsOver(failed, undefined, undefined, undefined, { current: failure })(
        't-failed',
        new AbortController().signal,
      );
    expect(await wait(limit)).toEqual({
      status: 'failed',
      reason: `The agent thread failed: ${limit}`,
    });
  });

  test('a stop while a failed turn is asked again for its cause ends the wait', async () => {
    const controller = new AbortController();
    const wait = waitsOver({ current: { status: 'failed', createdAt: created } })(
      't-failed-stop',
      controller.signal,
    );
    await Bun.sleep(1);
    controller.abort();
    expect(await wait).toEqual({ status: 'cancelled', reason: 'The run was stopped.' });
  });

  test('a follow-up counts as done only once the thread finishes again', async () => {
    const before = '2026-11-16T10:00:00.000Z';
    // Still showing the previous run's completion: the follow-up has not run yet.
    const record: RecordSlot = {
      current: {
        status: 'completed',
        createdAt: created,
        completedAt: before,
      },
    };
    const wait = waitsOver(record)('t4', new AbortController().signal, {
      completedAt: before,
      sentAt: before,
    });
    await Bun.sleep(1);
    expect(isWaitingOn('t4')).toBe(true);

    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: '2026-11-16T10:05:00.000Z',
    };
    signalThreadTerminal('t4');

    expect((await wait).status).toBe('completed');
  });

  test('a follow-up on a thread that finished days ago is not stale at once', async () => {
    const daysAgo = new Date(0).toISOString();
    const sentAt = new Date(5 * 24 * 60 * 60 * 1000).toISOString();
    const record: RecordSlot = {
      current: { status: 'running', createdAt: daysAgo, completedAt: null },
    };
    const controller = new AbortController();
    // "Now" is a minute after the follow-up was sent, days after the last finish.
    const wait = waitsOver(record, () => Date.parse(sentAt) + 60_000)('t5', controller.signal, {
      completedAt: daysAgo,
      sentAt,
    });
    await Bun.sleep(1);
    expect(isWaitingOn('t5')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('a finished turn with a background job still running is not a finished agent', async () => {
    // Issue #229: the agent ended its turn to wait for its test job. Moving on
    // then found no commit and removed the checkout with its uncommitted work.
    const finishedAt = new Date(1_000).toISOString();
    const record: RecordSlot = {
      current: { status: 'completed', createdAt: created, completedAt: finishedAt },
    };
    const wakes = { current: [{ live: true, updatedAt: created }] };
    let settled = false;
    const wait = waitsOver(
      record,
      () => 5_000,
      wakes,
    )('t-job', new AbortController().signal).then((outcome) => {
      settled = true;
      return outcome;
    });
    await Bun.sleep(1);
    expect(settled).toBe(false);

    // The job ended and woke the agent, which runs and finishes again.
    wakes.current = [{ live: false, updatedAt: new Date(6_000).toISOString() }];
    record.current = { status: 'running', createdAt: created, completedAt: finishedAt };
    signalThreadTerminal('t-job');
    await Bun.sleep(1);
    expect(settled).toBe(false);

    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(9_000).toISOString(),
    };
    signalThreadTerminal('t-job');
    expect((await wait).status).toBe('completed');
  });

  test('a job that just ended holds the step while its wake starts, but not forever', async () => {
    const record: RecordSlot = {
      current: {
        status: 'completed',
        createdAt: created,
        completedAt: new Date(1_000).toISOString(),
      },
    };
    const wakes = { current: [{ live: false, updatedAt: new Date(2_000).toISOString() }] };
    let clock = 3_000;
    let settled = false;
    const wait = waitsOver(
      record,
      () => clock,
      wakes,
    )('t-woke', new AbortController().signal).then((outcome) => {
      settled = true;
      return outcome;
    });
    await Bun.sleep(1);
    expect(settled).toBe(false);

    // The wake never started the agent: after the grace the turn stands.
    clock = 2_000 + WAKE_GRACE_MS;
    signalThreadTerminal('t-woke');
    expect((await wait).status).toBe('completed');
  });

  test('a job that ended before the turn finished does not hold the step', async () => {
    const record = {
      current: {
        status: 'completed',
        createdAt: created,
        completedAt: new Date(5_000).toISOString(),
      },
    };
    const wakes = { current: [{ live: false, updatedAt: new Date(4_000).toISOString() }] };
    const outcome = await waitsOver(
      record,
      () => 5_500,
      wakes,
    )('t-old-job', new AbortController().signal);
    expect(outcome.status).toBe('completed');
  });

  test('a follow-up queued behind a running turn is not settled by that turn ending', async () => {
    // #449: the factory sent the implement prompt again while the agent ran;
    // it waited in the queue, and the running turn's end was taken for its end.
    const finishedAt = new Date(9_000).toISOString();
    const record: RecordSlot = {
      current: { status: 'completed', createdAt: created, completedAt: finishedAt },
    };
    const pending = { current: true };
    let settled = false;
    const wait = waitsOver(
      record,
      () => 9_500,
      { current: [] },
      pending,
    )('t-queued', new AbortController().signal, { completedAt: null, sentAt: created }).then(
      (outcome) => {
        settled = true;
        return outcome;
      },
    );
    await Bun.sleep(1);
    expect(settled).toBe(false);

    // The queue hands the follow-up over: the agent runs it, then finishes.
    pending.current = false;
    record.current = { status: 'running', createdAt: created, completedAt: finishedAt };
    signalThreadTerminal('t-queued');
    await Bun.sleep(1);
    expect(settled).toBe(false);

    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(20_000).toISOString(),
    };
    signalThreadTerminal('t-queued');
    expect((await wait).status).toBe('completed');
  });

  test('an unanswered message holds the step only within the grace after the finish', async () => {
    const record = {
      current: {
        status: 'completed',
        createdAt: created,
        completedAt: new Date(1_000).toISOString(),
      },
    };
    const outcome = await waitsOver(
      record,
      () => 1_000 + WAKE_GRACE_MS,
      { current: [] },
      { current: true },
    )('t-stuck-queue', new AbortController().signal);
    expect(outcome.status).toBe('completed');
  });

  test('a stopped thread is settled even with a job still running', async () => {
    const record = { current: { status: 'stopped', createdAt: created, completedAt: created } };
    const wakes = { current: [{ live: true, updatedAt: created }] };
    const outcome = await waitsOver(
      record,
      () => 0,
      wakes,
    )('t-stopped', new AbortController().signal);
    expect(outcome.status).toBe('stopped');
  });

  test('a thread that no longer exists fails the step', async () => {
    const outcome = await waitsOver({ current: null })('gone', new AbortController().signal);
    expect(outcome.status).toBe('missing');
  });

  test('a thread running past the stale limit fails the step', async () => {
    const record = { current: { status: 'running', createdAt: created } };
    const outcome = await waitsOver(record, () => 25 * 60 * 60 * 1000)(
      't2',
      new AbortController().signal,
    );
    expect(outcome.status).toBe('stale');
  });

  test('stopping the run ends the wait', async () => {
    const controller = new AbortController();
    const wait = waitsOver({ current: { status: 'running', createdAt: created } })(
      't3',
      controller.signal,
    );
    await Bun.sleep(1);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  describe('an answer left in a turn that never ended', () => {
    const QUIET_MS = 10 * 60 * 1000;
    const answeredAt = new Date(60_000).toISOString();

    /** A waiter that reports quiet answers, over a running thread and its newest message. */
    function quietWaits(activity: { current: ThreadActivity | null }, clock: { now: number }) {
      return createThreadWaits({
        readThread: async () => ({ status: 'running', createdAt: created }),
        readWakeSources: async () => [],
        readInterruptions: async () => NO_RESUMES,
        readOutput: async () => 'the verdict',
        readActivity: async () => activity.current,
        quietAnswerMs: QUIET_MS,
        sleep: (_ms, signal) =>
          new Promise((_resolve, reject) =>
            signal?.addEventListener('abort', () => reject(new Error())),
          ),
        now: () => clock.now,
      });
    }

    test('is reported idle with the answer once it stayed quiet past the limit', async () => {
      // Seen in run 51eb478c: the reviewer wrote its verdict, but a bare
      // `wait` in its sandboxed shell kept the CLI's turn open, and the
      // thread stayed running until someone killed the shell.
      const activity = { current: { messageId: 'm1', at: answeredAt, answered: true } };
      const clock = { now: Date.parse(answeredAt) + 60_000 };
      const wait = quietWaits(activity, clock)('t-quiet', new AbortController().signal);
      await Bun.sleep(1);
      expect(isWaitingOn('t-quiet')).toBe(true);

      clock.now = Date.parse(answeredAt) + QUIET_MS + 1;
      signalThreadTerminal('t-quiet');
      expect(await wait).toMatchObject({ status: 'idle', output: 'the verdict' });
    });

    test('a step still in progress is not an answer, however long it takes', async () => {
      // A long tool call: the newest message is the one that called it.
      const activity = { current: { messageId: 'm1', at: answeredAt, answered: false } };
      const clock = { now: Date.parse(answeredAt) + 2 * QUIET_MS };
      const controller = new AbortController();
      const wait = quietWaits(activity, clock)('t-tool', controller.signal);
      await Bun.sleep(1);
      expect(isWaitingOn('t-tool')).toBe(true);
      controller.abort();
      expect((await wait).status).toBe('cancelled');
    });

    test("on a follow-up, the previous answer is not the follow-up's", async () => {
      const activity = { current: { messageId: 'old', at: answeredAt, answered: true } };
      const clock = { now: Date.parse(answeredAt) + 2 * QUIET_MS };
      const wait = quietWaits(activity, clock)('t-again', new AbortController().signal, {
        completedAt: created,
        sentAt: new Date(clock.now).toISOString(),
      });
      await Bun.sleep(1);
      expect(isWaitingOn('t-again')).toBe(true);

      const newAt = new Date(clock.now).toISOString();
      activity.current = { messageId: 'new', at: newAt, answered: true };
      clock.now += QUIET_MS + 1;
      signalThreadTerminal('t-again');
      expect((await wait).status).toBe('idle');
    });

    test('a waiter without the limit keeps waiting', async () => {
      const record: RecordSlot = { current: { status: 'running', createdAt: created } };
      const controller = new AbortController();
      const wait = waitsOver(record, () => 2 * QUIET_MS)('t-off', controller.signal);
      await Bun.sleep(1);
      expect(isWaitingOn('t-off')).toBe(true);
      controller.abort();
      expect((await wait).status).toBe('cancelled');
    });
  });
});

describe('a runner interruption', () => {
  const HOUR = 60 * 60 * 1000;
  const interruptedAt = new Date(10 * 60_000).toISOString();

  /** The run's side of the waits: the resumes it sent and what it said about the runner. */
  function hooksOver(answers: Result<void, string>[] = []) {
    const resumes: string[] = [];
    const shown: boolean[] = [];
    const stopped: string[] = [];
    const hooks: InterruptionHooks = {
      resume: async (threadId) => {
        resumes.push(threadId);
        return answers.shift() ?? ok(undefined);
      },
      waitingForRunner: async (waiting) => {
        shown.push(waiting);
      },
      stop: async (threadId) => {
        stopped.push(threadId);
      },
    };
    return { hooks, resumes, shown, stopped };
  }

  function interruptionWaits(
    record: RecordSlot,
    history: { current: InterruptionHistory },
    clock: { now: number },
  ) {
    return createThreadWaits({
      readThread: async () => record.current,
      readWakeSources: async () => [],
      readPendingInput: async () => false,
      readInterruptions: async () => history.current,
      readOutput: async () => 'summary',
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(new Error())),
        ),
      now: () => clock.now,
    });
  }

  test('running, interrupted, running again and completed ends completed', async () => {
    // Run 8727edaf: the runner restarted, marked the thread interrupted and
    // resumed it 4 s later, but the step had already failed on `interrupted`.
    const record: RecordSlot = { current: { status: 'running', createdAt: created } };
    const clock = { now: Date.parse(interruptedAt) };
    const { hooks, shown } = hooksOver();
    const wait = interruptionWaits(record, { current: NO_RESUMES }, clock)(
      't-int',
      new AbortController().signal,
      undefined,
      hooks,
    );
    await Bun.sleep(1);

    record.current = { status: 'interrupted', createdAt: created, completedAt: interruptedAt };
    signalThreadTerminal('t-int');
    await Bun.sleep(1);
    expect(isWaitingOn('t-int')).toBe(true);
    expect(shown).toEqual([false, true]);

    record.current = { status: 'running', createdAt: created, completedAt: interruptedAt };
    signalThreadTerminal('t-int');
    await Bun.sleep(1);
    expect(isWaitingOn('t-int')).toBe(true);

    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(20 * 60_000).toISOString(),
    };
    signalThreadTerminal('t-int');
    expect(await wait).toEqual({ status: 'completed', output: 'summary' });
    expect(shown).toEqual([false, true, false]);
  });

  test('a thread nobody resumed within the grace gets one resume from the factory', async () => {
    const record: RecordSlot = {
      current: { status: 'interrupted', createdAt: created, completedAt: interruptedAt },
    };
    const clock = { now: Date.parse(interruptedAt) + 1_000 };
    const { hooks, resumes } = hooksOver();
    const controller = new AbortController();
    const wait = interruptionWaits(record, { current: NO_RESUMES }, clock)(
      't-resume',
      controller.signal,
      undefined,
      hooks,
    );
    await Bun.sleep(1);
    // Within the grace the runner's own resume may still come.
    expect(resumes).toEqual([]);

    clock.now = Date.parse(interruptedAt) + WAKE_GRACE_MS + 1;
    signalThreadTerminal('t-resume');
    await Bun.sleep(1);
    expect(resumes).toEqual(['t-resume']);

    // The next look, before the resume ran: not sent twice.
    clock.now += 30_000;
    signalThreadTerminal('t-resume');
    await Bun.sleep(1);
    expect(resumes).toEqual(['t-resume']);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('an offline runner fails nothing: the resume is tried again at a later look', async () => {
    const record: RecordSlot = {
      current: { status: 'interrupted', createdAt: created, completedAt: interruptedAt },
    };
    const clock = { now: Date.parse(interruptedAt) + WAKE_GRACE_MS + 1 };
    const { hooks, resumes } = hooksOver([err('runner offline'), err('runner offline')]);
    const controller = new AbortController();
    const wait = interruptionWaits(record, { current: NO_RESUMES }, clock)(
      't-offline',
      controller.signal,
      undefined,
      hooks,
    );
    await Bun.sleep(1);
    expect(resumes).toHaveLength(1);

    // A month later the runner is still away: still waiting, never stale.
    clock.now += 30 * 24 * HOUR;
    signalThreadTerminal('t-offline');
    await Bun.sleep(1);
    expect(isWaitingOn('t-offline')).toBe(true);
    expect(resumes).toHaveLength(2);

    clock.now += 30_000;
    signalThreadTerminal('t-offline');
    await Bun.sleep(1);
    expect(resumes).toHaveLength(3);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('a third interruption without progress fails the step', async () => {
    const record: RecordSlot = {
      current: { status: 'interrupted', createdAt: created, completedAt: interruptedAt },
    };
    // Two resumes since the agent's last message, and the thread interrupted again.
    const history = {
      current: { resumesSinceProgress: 2, lastResumeAt: new Date(60_000).toISOString() },
    };
    const { hooks, resumes } = hooksOver();
    const outcome = await interruptionWaits(record, history, {
      now: Date.parse(interruptedAt) + WAKE_GRACE_MS + 1,
    })('t-loop', new AbortController().signal, undefined, hooks);
    expect(outcome).toEqual({ status: 'failed', reason: RUNNER_CRASH_LOOP_REASON });
    expect(resumes).toEqual([]);
  });

  test('a crash loop the runner resumed again is failed and its thread stopped', async () => {
    const record: RecordSlot = {
      current: { status: 'running', createdAt: created, completedAt: interruptedAt },
    };
    const history = { current: { resumesSinceProgress: 3, lastResumeAt: interruptedAt } };
    const { hooks, stopped } = hooksOver();
    const outcome = await interruptionWaits(record, history, {
      now: Date.parse(interruptedAt) + 1_000,
    })('t-loop2', new AbortController().signal, undefined, hooks);
    expect(outcome.reason).toBe(RUNNER_CRASH_LOOP_REASON);
    expect(stopped).toEqual(['t-loop2']);
  });

  test('two interruptions without progress go on waiting', async () => {
    const record: RecordSlot = {
      current: { status: 'interrupted', createdAt: created, completedAt: interruptedAt },
    };
    const history = { current: { resumesSinceProgress: 1, lastResumeAt: created } };
    const controller = new AbortController();
    const wait = interruptionWaits(record, history, { now: Date.parse(interruptedAt) })(
      't-two',
      controller.signal,
    );
    await Bun.sleep(1);
    expect(isWaitingOn('t-two')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('the stale limit does not count the time the thread spent interrupted', async () => {
    // Started 30 h ago, interrupted for 29 h, resumed an hour ago.
    const start = 0;
    const resumedAt = new Date(start + 29 * HOUR).toISOString();
    const record: RecordSlot = {
      current: { status: 'running', createdAt: created, completedAt: interruptedAt },
    };
    const history = { current: { resumesSinceProgress: 1, lastResumeAt: resumedAt } };
    const controller = new AbortController();
    const wait = interruptionWaits(record, history, { now: start + 30 * HOUR })(
      't-stale',
      controller.signal,
    );
    await Bun.sleep(1);
    expect(isWaitingOn('t-stale')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('an interrupted thread is never stale, however long its runner is away', async () => {
    const record: RecordSlot = {
      current: { status: 'interrupted', createdAt: created, completedAt: interruptedAt },
    };
    const controller = new AbortController();
    const wait = interruptionWaits(
      record,
      { current: NO_RESUMES },
      { now: 60 * 24 * HOUR },
    )('t-away', controller.signal);
    await Bun.sleep(1);
    expect(isWaitingOn('t-away')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });
});

describe('factory thread waits over the database', () => {
  const finishedAt = '2026-11-24T07:09:08.975Z';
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
    seedThread(testDb.db, {
      id: 't1',
      projectId: 'p1',
      userId: 'alice',
      status: 'completed',
      completedAt: finishedAt,
    });
  });

  /** One look at the thread: settled, or still held (`null`). */
  async function settles(): Promise<string | null> {
    const controller = new AbortController();
    const waits = createThreadWaits({
      now: () => Date.parse(finishedAt) + 1_000,
      sleep: async () => controller.abort(),
    });
    const outcome = await waits('t1', controller.signal);
    return outcome.status === 'cancelled' ? null : outcome.status;
  }

  test('a thread failed by its required worktree setup says why (worktree-setup-queue)', async () => {
    testDb.db.update(testDb.schema.threads).set({ status: 'failed' }).run();
    testDb.db
      .insert(testDb.schema.threadEvents)
      .values({
        id: 'ev-setup',
        threadId: 't1',
        eventType: 'worktree:created',
        data: JSON.stringify({
          ok: false,
          branch: 'b',
          steps: [],
          error: 'Worktree setup failed: "bun install": timed out',
        }),
        createdAt: finishedAt,
      })
      .run();
    const controller = new AbortController();
    const outcome = await createThreadWaits({
      now: () => Date.parse(finishedAt) + 1_000,
      sleep: async () => controller.abort(),
    })('t1', controller.signal);
    expect(outcome).toEqual({
      status: 'failed',
      reason: 'The agent thread failed: Worktree setup failed: "bun install": timed out',
    });
    expect(await threadFailureReason('t1')).toBe('Worktree setup failed: "bun install": timed out');
  });

  describe('why a failed turn failed', () => {
    const at = (second: number) =>
      new Date(Date.parse('2026-11-24T07:00:00.000Z') + second * 1000).toISOString();
    const NO_CAUSE =
      'The agent thread ended failed and no cause was reported. Open the thread to see what happened, then retry the run.';

    beforeEach(() => {
      testDb.db.update(testDb.schema.threads).set({ status: 'failed' }).run();
      seedMessage(testDb.db, { id: 'prompt', threadId: 't1', timestamp: at(0) });
    });

    const event = (eventType: string, data: { error?: string; status?: string }, second: number) =>
      seedThreadEvent(testDb.db, {
        threadId: 't1',
        eventType,
        data: JSON.stringify(data),
        createdAt: at(second),
      });

    /** The step's outcome; `naps` counts the pauses before it, `onNap` runs in each. */
    async function outcomeOf(after?: WaitAfter, onNap?: () => void) {
      let naps = 0;
      const outcome = await createThreadWaits({
        sleep: async () => {
          naps += 1;
          if (naps > 100) throw new Error('the wait never ends');
          onNap?.();
        },
      })('t1', new AbortController().signal, after);
      return { outcome, naps };
    }

    test('an agent that could not start says why, on one line', async () => {
      event('agent:error', { error: 'Claude Code is\n  not installed' }, 1);
      const { outcome, naps } = await outcomeOf();
      expect(outcome).toEqual({
        status: 'failed',
        reason: 'The agent thread failed: Claude Code is not installed',
      });
      expect(naps).toBe(0);
    });

    test('a long error is cut', async () => {
      event('agent:error', { error: 'x'.repeat(1000) }, 1);
      const { outcome } = await outcomeOf();
      expect(outcome.reason).toBe(`The agent thread failed: ${'x'.repeat(299)}…`);
    });

    test("a follow-up's own error is shown, not the one of the turn before", async () => {
      event('agent:result', { status: 'failed', error: 'overloaded' }, 1);
      event('agent:error', { error: 'The process exited with code 1' }, 12);
      const { outcome } = await outcomeOf({ completedAt: at(1), sentAt: at(10) });
      expect(outcome.reason).toBe('The agent thread failed: The process exited with code 1');
    });

    test("a result's error comes before the process's", async () => {
      event('agent:result', { status: 'failed', error: 'overloaded' }, 1);
      event('agent:error', { error: 'The process exited with code 1' }, 2);
      expect((await outcomeOf()).outcome.reason).toBe('The agent thread failed: overloaded');
    });

    test("an earlier turn's error is not the reason of the newest turn's failure", async () => {
      event('agent:error', { error: 'The process exited with code 1' }, 1);
      event('agent:result', { status: 'failed', error: 'overloaded' }, 12);
      const { outcome } = await outcomeOf({ completedAt: at(1), sentAt: at(10) });
      expect(outcome.reason).toBe('The agent thread failed: overloaded');
    });

    test('errors of earlier turns are not shown when the newest one gave none', async () => {
      event('agent:error', { error: 'The process exited with code 1' }, 1);
      event('agent:result', { status: 'failed', error: 'overloaded' }, 2);
      const { outcome } = await outcomeOf({ completedAt: at(1), sentAt: at(10) });
      expect(outcome).toEqual({ status: 'failed', reason: NO_CAUSE });
    });

    test.each([
      ['a message', { role: 'user' }],
      ["a command's end", { role: 'assistant', content: '', author: 'background' }],
    ])('a turn started by %s is a new one, without a follow-up of the wait', async (_by, row) => {
      event('agent:error', { error: 'The process exited with code 1' }, 1);
      seedMessage(testDb.db, { id: 'next', threadId: 't1', timestamp: at(10), ...row });
      expect((await outcomeOf()).outcome.reason).toBe(NO_CAUSE);
    });

    test('an error stored just after the status is not lost', async () => {
      const { outcome } = await outcomeOf(undefined, () =>
        event('agent:error', { error: 'The process exited with code 1' }, 1),
      );
      expect(outcome.reason).toBe('The agent thread failed: The process exited with code 1');
    });

    test('without any error, the reason says what the member can do', async () => {
      const { outcome, naps } = await outcomeOf();
      expect(outcome).toEqual({ status: 'failed', reason: NO_CAUSE });
      expect(naps).toBeLessThanOrEqual(10);
    });

    test('a stopped thread gets no reason and no second read', async () => {
      testDb.db.update(testDb.schema.threads).set({ status: 'stopped' }).run();
      expect(await outcomeOf()).toEqual({ outcome: { status: 'stopped' }, naps: 0 });
    });
  });

  test('a message still in the queue holds a finished thread', async () => {
    seedMessageQueue(testDb.db, { threadId: 't1' });
    expect(await settles()).toBeNull();
  });

  test('a user message newer than the finish holds a finished thread', async () => {
    seedMessage(testDb.db, { threadId: 't1', timestamp: '2026-11-24T07:09:09.112Z' });
    expect(await settles()).toBeNull();
  });

  function seedRunningJob(kind: 'command' | 'service') {
    testDb.db
      .insert(testDb.schema.jobs)
      .values({
        id: `job-${kind}`,
        threadId: 't1',
        userId: 'alice',
        command: kind === 'service' ? 'emulator -avd test' : 'bun test',
        logPath: '/jobs/log',
        exitPath: '/jobs/exit',
        kind,
        status: 'running',
        startedAt: finishedAt,
        updatedAt: finishedAt,
      })
      .run();
  }

  test('a running command holds a finished thread', async () => {
    seedRunningJob('command');
    expect(await settles()).toBeNull();
  });

  test('a running service (an emulator) does not hold a finished thread', async () => {
    seedRunningJob('service');
    expect(await settles()).toBe('completed');
  });

  test('a thread with every message answered is settled', async () => {
    seedMessage(testDb.db, { threadId: 't1', timestamp: '2026-11-24T07:01:32.782Z' });
    expect(await settles()).toBe('completed');
  });

  describe('the crash-loop count', () => {
    const resumeAt = (minute: number) =>
      new Date(Date.parse(finishedAt) + minute * 60_000).toISOString();

    beforeEach(() => {
      testDb.db
        .update(testDb.schema.threads)
        .set({ status: 'interrupted', completedAt: resumeAt(10) })
        .run();
      seedMessage(testDb.db, {
        id: 'progress',
        threadId: 't1',
        role: 'assistant',
        content: 'working on it',
        timestamp: resumeAt(0),
      });
    });

    /** One look at the interrupted thread: its outcome, or null while it waits. */
    async function looks(): Promise<string | null> {
      const controller = new AbortController();
      const waits = createThreadWaits({
        now: () => Date.parse(resumeAt(10)) + 1_000,
        sleep: async () => controller.abort(),
      });
      const outcome = await waits('t1', controller.signal);
      return outcome.status === 'cancelled' ? null : (outcome.reason ?? outcome.status);
    }

    test("the runner's and the factory's resumes since the last agent message are counted", async () => {
      seedMessage(testDb.db, {
        id: 'r1',
        threadId: 't1',
        content: 'continue',
        author: AUTO_RESUME_MESSAGE_AUTHOR,
        timestamp: resumeAt(1),
      });
      seedMessage(testDb.db, {
        id: 'r2',
        threadId: 't1',
        content: FACTORY_RESUME_PROMPT,
        timestamp: resumeAt(5),
      });
      expect(await looks()).toBe(RUNNER_CRASH_LOOP_REASON);
    });

    test('an agent message between the interruptions resets the count', async () => {
      seedMessage(testDb.db, {
        id: 'r1',
        threadId: 't1',
        content: 'continue',
        author: AUTO_RESUME_MESSAGE_AUTHOR,
        timestamp: resumeAt(1),
      });
      seedMessage(testDb.db, {
        id: 'more',
        threadId: 't1',
        role: 'assistant',
        content: 'progress after the resume',
        timestamp: resumeAt(2),
      });
      seedMessage(testDb.db, {
        id: 'r2',
        threadId: 't1',
        content: 'continue',
        author: AUTO_RESUME_MESSAGE_AUTHOR,
        timestamp: resumeAt(5),
      });
      expect(await looks()).toBeNull();
    });
  });
});
