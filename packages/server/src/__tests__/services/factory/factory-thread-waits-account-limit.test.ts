/**
 * A step's wait through its account usage limit (openspec
 * factory-account-limit-pause, D2): a turn the limit cut is not an outcome;
 * the wait notes it, waits until its hooks let it go on, continues the thread
 * once, and reports a continued turn that got past the limit. Then the hooks
 * a run's waits use, on the real pause store.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { ok, okAsync, type Result } from 'neverthrow';

import { accountLimitHooks } from '../../../services/factory/engine/factory-step-capabilities/build-account-limit.js';
import {
  ACCOUNT_LIMIT_CONTINUE_PROMPT,
  createThreadWaits,
  isWaitingOn,
  signalThreadTerminal,
  type AccountLimitHooks,
  type ThreadAccountLimit,
  type ThreadRecord,
} from '../../../services/factory/engine/factory-thread-waits.js';
import {
  createAccountPausesRepository,
  type AccountPausesRepository,
} from '../../../services/factory/runs/index.js';
import { createTestDb, seedProject, seedThread, seedThreadEvent } from '../../helpers/test-db.js';

const created = new Date(0).toISOString();

/** The parts of a stored `agent:result` the limit reader looks at. */
interface StoredResult {
  status: string;
  errorReason: string;
  error: string;
  accountLimit?: { resetsAt?: string; window?: string };
}
const cutAt = new Date(60_000).toISOString();
const LIMIT: ThreadAccountLimit = {
  provider: 'claude',
  resetsAt: '2026-12-15T19:40:00.000Z',
  window: 'five_hour',
};
const PROBE_WINDOW = 90_000;

interface Slot<T> {
  current: T;
}

/** The run's side of the wait, as the hooks see it. */
function fakeHooks(allowed: Slot<boolean>) {
  const hits: ThreadAccountLimit[] = [];
  const continued: string[] = [];
  const passed: ThreadAccountLimit[] = [];
  const hooks: AccountLimitHooks = {
    hit: async (limit) => {
      hits.push(limit);
    },
    mayContinue: async () => allowed.current,
    continue: async (threadId): Promise<Result<void, string>> => {
      continued.push(threadId);
      return ok(undefined);
    },
    passed: async (limit) => {
      passed.push(limit);
    },
  };
  return { hooks, hits, continued, passed };
}

function waitsOver(
  record: Slot<ThreadRecord>,
  limit: Slot<ThreadAccountLimit | null>,
  clock: Slot<number>,
) {
  return createThreadWaits({
    readThread: async () => record.current,
    readWakeSources: async () => [],
    readPendingInput: async () => false,
    readInterruptions: async () => ({ resumesSinceProgress: 0, lastResumeAt: null }),
    readOutput: async () => 'summary',
    readFailure: async () => "You've hit your session limit",
    readAccountLimit: async () => limit.current,
    probeWindowMs: PROBE_WINDOW,
    // Only a signal or a stop wakes it.
    sleep: (_ms, signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error())),
      ),
    now: () => clock.current,
  });
}

const look = async (threadId: string) => {
  signalThreadTerminal(threadId);
  await Bun.sleep(1);
};

describe('a step cut by the account usage limit', () => {
  test('waits instead of failing, and continues the same thread once the limit lifts', async () => {
    const record: Slot<ThreadRecord> = {
      current: { status: 'failed', createdAt: created, completedAt: cutAt },
    };
    const limit: Slot<ThreadAccountLimit | null> = { current: LIMIT };
    const clock = { current: Date.parse(cutAt) + 1_000 };
    const allowed = { current: false };
    const { hooks, hits, continued, passed } = fakeHooks(allowed);
    const wait = waitsOver(record, limit, clock)(
      't-limit',
      new AbortController().signal,
      undefined,
      {
        resume: async () => ok(undefined),
        accountLimit: hooks,
      },
    );
    await Bun.sleep(1);
    expect(isWaitingOn('t-limit')).toBe(true);
    expect(hits).toEqual([LIMIT]);

    // Looks while the pause holds: the limit is noted once per turn, nothing is sent.
    await look('t-limit');
    expect(hits).toHaveLength(1);
    expect(continued).toEqual([]);

    allowed.current = true;
    await look('t-limit');
    expect(continued).toEqual(['t-limit']);
    // Before the runner takes the follow-up the thread still shows the cut turn: not sent twice.
    await look('t-limit');
    expect(continued).toEqual(['t-limit']);
    expect(passed).toEqual([]);

    record.current = { status: 'running', createdAt: created, completedAt: cutAt };
    limit.current = null;
    await look('t-limit');
    record.current = {
      status: 'completed',
      createdAt: created,
      completedAt: new Date(10 * 60_000).toISOString(),
    };
    signalThreadTerminal('t-limit');
    expect(await wait).toEqual({ status: 'completed', output: 'summary' });
    // The continued turn finished without the limit: it got past it.
    expect(passed).toEqual([LIMIT]);
  });

  test('a continued turn that runs the probe window got past the limit while the step goes on', async () => {
    const record: Slot<ThreadRecord> = {
      current: { status: 'failed', createdAt: created, completedAt: cutAt },
    };
    const clock = { current: Date.parse(cutAt) };
    const { hooks, passed } = fakeHooks({ current: true });
    const controller = new AbortController();
    const wait = waitsOver(record, { current: LIMIT }, clock)(
      't-probe',
      controller.signal,
      undefined,
      {
        resume: async () => ok(undefined),
        accountLimit: hooks,
      },
    );
    await Bun.sleep(1);

    record.current = { status: 'running', createdAt: created, completedAt: cutAt };
    await look('t-probe');
    clock.current += PROBE_WINDOW - 1;
    await look('t-probe');
    expect(passed).toEqual([]);
    clock.current += 2;
    await look('t-probe');
    expect(passed).toEqual([LIMIT]);
    expect(isWaitingOn('t-probe')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('a continued turn the limit cuts again is noted again, not passed', async () => {
    const record: Slot<ThreadRecord> = {
      current: { status: 'failed', createdAt: created, completedAt: cutAt },
    };
    const clock = { current: Date.parse(cutAt) };
    const allowed = { current: true };
    const { hooks, hits, continued, passed } = fakeHooks(allowed);
    const controller = new AbortController();
    const wait = waitsOver(record, { current: LIMIT }, clock)(
      't-again',
      controller.signal,
      undefined,
      {
        resume: async () => ok(undefined),
        accountLimit: hooks,
      },
    );
    await Bun.sleep(1);
    expect(continued).toEqual(['t-again']);

    allowed.current = false;
    record.current = {
      status: 'failed',
      createdAt: created,
      completedAt: new Date(120_000).toISOString(),
    };
    await look('t-again');
    expect(hits).toHaveLength(2);
    expect(passed).toEqual([]);
    expect(isWaitingOn('t-again')).toBe(true);
    controller.abort();
    expect((await wait).status).toBe('cancelled');
  });

  test('any other failed turn, or a wait without the hooks, fails the step as before', async () => {
    const record: Slot<ThreadRecord> = {
      current: { status: 'failed', createdAt: created, completedAt: cutAt },
    };
    const clock = { current: 0 };
    const { hooks } = fakeHooks({ current: false });
    const providerError = await waitsOver(record, { current: null }, clock)(
      't-other',
      new AbortController().signal,
      undefined,
      { resume: async () => ok(undefined), accountLimit: hooks },
    );
    expect(providerError.status).toBe('failed');

    const noHooks = await waitsOver(
      record,
      { current: LIMIT },
      clock,
    )('t-nohooks', new AbortController().signal);
    expect(noHooks.status).toBe('failed');
  });
});

describe("a run's account-limit hooks", () => {
  let pauses: AccountPausesRepository;
  let said: Array<{ resetsAt: string | null } | null>;
  let sent: Array<[string, string]>;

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
    pauses = createAccountPausesRepository();
    said = [];
    sent = [];
  });

  const hooksFor = (runId: string) =>
    accountLimitHooks(
      {
        pauses,
        runs: {
          noteAccountLimitWait: (_runId, wait) => {
            said.push(wait);
            return okAsync(true);
          },
        },
        send: async (threadId, content) => {
          sent.push([threadId, content]);
          return ok(undefined);
        },
      },
      { runId, userId: 'u1' },
    );
  const KEY = { userId: 'u1', provider: 'claude' };

  test('the limit opens the account pause, says it on the run, and holds every run', async () => {
    const r1 = hooksFor('r1');
    await r1.hit(LIMIT);
    expect((await pauses.active(KEY))._unsafeUnwrap()).toMatchObject({
      state: 'paused',
      resetsAt: LIMIT.resetsAt,
    });
    expect(said).toEqual([{ resetsAt: LIMIT.resetsAt }]);
    expect(await r1.mayContinue(LIMIT)).toBe(false);
    expect(await hooksFor('r2').mayContinue(LIMIT)).toBe(false);
  });

  test('the probe may go on, continues and lifts the pause; the others go on after', async () => {
    const r1 = hooksFor('r1');
    await r1.hit(LIMIT);
    await pauses.startProbe(KEY, 'r1');
    expect(await r1.mayContinue(LIMIT)).toBe(true);
    expect(await hooksFor('r2').mayContinue(LIMIT)).toBe(false);

    (await r1.continue('t1'))._unsafeUnwrap();
    expect(sent).toEqual([['t1', ACCOUNT_LIMIT_CONTINUE_PROMPT]]);
    expect(said.at(-1)).toBeNull();

    // Another run passing does not lift the probe's pause.
    await hooksFor('r2').passed(LIMIT);
    expect((await pauses.active(KEY))._unsafeUnwrap()).not.toBeNull();
    await r1.passed(LIMIT);
    expect((await pauses.active(KEY))._unsafeUnwrap()).toBeNull();
    expect(await hooksFor('r2').mayContinue(LIMIT)).toBe(true);
  });

  test('the probe hitting the limit again pauses with the new reset', async () => {
    const r1 = hooksFor('r1');
    await r1.hit(LIMIT);
    await pauses.startProbe(KEY, 'r1');
    const later = { ...LIMIT, resetsAt: '2026-12-16T00:00:00.000Z' };
    await r1.hit(later);
    expect((await pauses.active(KEY))._unsafeUnwrap()).toMatchObject({
      state: 'paused',
      resetsAt: later.resetsAt,
      probeRunId: null,
    });
  });
});

describe('the stored account limit', () => {
  test("is read from the thread's newest result, and only when it says account_limit", async () => {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db);
    seedThread(testDb.db, { id: 't-db', status: 'failed', completedAt: cutAt });
    const result = (data: StoredResult, createdAt: string) =>
      seedThreadEvent(testDb.db, {
        threadId: 't-db',
        eventType: 'agent:result',
        data: JSON.stringify(data),
        createdAt,
      });
    result({ status: 'failed', errorReason: 'provider_error', error: 'overloaded' }, cutAt);
    result(
      {
        status: 'failed',
        errorReason: 'account_limit',
        error: "You've hit your session limit",
        accountLimit: { resetsAt: '2026-12-15T19:40:00.000Z', window: 'five_hour' },
      },
      new Date(61_000).toISOString(),
    );

    const allowed = { current: false };
    const { hooks, hits } = fakeHooks(allowed);
    const controller = new AbortController();
    // The stored readers, with a poll that only a signal or a stop wakes.
    const wait = createThreadWaits({
      readWakeSources: async () => [],
      readPendingInput: async () => false,
      sleep: (_ms, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(new Error())),
        ),
    })('t-db', controller.signal, undefined, {
      resume: async () => ok(undefined),
      accountLimit: hooks,
    });
    await Bun.sleep(5);
    expect(hits).toEqual([{ provider: 'claude', resetsAt: LIMIT.resetsAt, window: 'five_hour' }]);
    controller.abort();
    expect((await wait).status).toBe('cancelled');

    // A newer result that is not the limit: the step fails as any failed turn.
    result(
      { status: 'failed', errorReason: 'provider_error', error: 'overloaded' },
      new Date(62_000).toISOString(),
    );
    const other = await createThreadWaits({
      readWakeSources: async () => [],
      readPendingInput: async () => false,
    })('t-db', new AbortController().signal, undefined, {
      resume: async () => ok(undefined),
      accountLimit: hooks,
    });
    expect(other.status).toBe('failed');
  });
});
