/**
 * The watcher's side of an account-limit pause (openspec
 * factory-account-limit-pause, D4): what each tick does to the enabler's open
 * pause, with an injected clock, on the real pause store; the runs are plain
 * values.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import {
  ACCOUNT_LIMIT_WAIT,
  encodeFactoryRunReason,
} from '@funny/shared/contracts/factory-run-vocabulary';

import { log } from '../../../lib/logger.js';
import {
  advanceAccountPause,
  accountLimitBlockedReason,
  PROBE_MARGIN_MS,
  PROBE_TIMEOUT_MS,
  superviseAccountPauses,
  UNKNOWN_RESET_PROBE_MS,
  type AccountPauseRuns,
} from '../../../services/factory/engine/factory-account-limit.js';
import {
  createAccountPausesRepository,
  type AccountPausesRepository,
  type FactoryRunView,
} from '../../../services/factory/runs/index.js';
import { createTestDb } from '../../helpers/test-db.js';

const KEY = { userId: 'u1', provider: 'claude' };
const RESET = '2026-12-15T19:40:00.000Z';
const WAITING = encodeFactoryRunReason({ kind: 'account-limit', resetsAt: RESET });

const run = (id: string, over: Partial<FactoryRunView> = {}): FactoryRunView =>
  ({
    id,
    state: 'working',
    failureReason: WAITING,
    threadIds: [`t-${id}`],
    ...over,
  }) as FactoryRunView;

/** A factory's runs, newest first. */
function runsOf(list: FactoryRunView[]): AccountPauseRuns {
  return {
    list: async () => list,
    get: async (runId) => list.find((r) => r.id === runId) ?? null,
  };
}

let clock: number;
let pauses: AccountPausesRepository;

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
  clock = Date.parse('2026-12-15T15:00:00.000Z');
  pauses = createAccountPausesRepository({ now: () => new Date(clock) });
});

const open = async () => (await pauses.active(KEY))._unsafeUnwrap()!;

describe('advancing an account-limit pause', () => {
  test('before the reset and its margin nothing moves', async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: 'five_hour' });
    const at = Date.parse(RESET) + PROBE_MARGIN_MS - 1;
    const after = await advanceAccountPause(pauses, runsOf([run('r1')]), await open(), at);
    expect(after).toMatchObject({ state: 'paused' });
  });

  test('past the reset, the oldest waiting run becomes the probe', async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: 'five_hour' });
    clock = Date.parse(RESET) + PROBE_MARGIN_MS;
    // Newest first: r3 is newest, r1 oldest; r2 is not waiting on the limit.
    const runs = runsOf([run('r3'), run('r2', { failureReason: null }), run('r1')]);
    const logged = spyOn(log, 'info');
    try {
      const after = await advanceAccountPause(pauses, runs, await open(), clock);
      expect(after).toMatchObject({ state: 'probing', probeRunId: 'r1' });
      expect(logged).toHaveBeenCalledWith('Issue factory account-limit pause: probe_started', {
        namespace: 'factory',
        transition: 'probe_started',
        userId: 'u1',
        provider: 'claude',
        runId: 'r1',
      });
    } finally {
      logged.mockRestore();
    }
  });

  test('without a reset time, the probe waits a fixed interval after the limit was last seen', async () => {
    await pauses.noteLimit(KEY, { resetsAt: null, window: null });
    const seen = clock;
    const runs = runsOf([run('r1')]);
    expect(
      await advanceAccountPause(pauses, runs, await open(), seen + UNKNOWN_RESET_PROBE_MS - 1),
    ).toMatchObject({ state: 'paused' });
    clock = seen + UNKNOWN_RESET_PROBE_MS;
    expect(await advanceAccountPause(pauses, runs, await open(), clock)).toMatchObject({
      state: 'probing',
      probeRunId: 'r1',
    });
  });

  test('past the reset with no run waiting, the pause expires', async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: null });
    clock = Date.parse(RESET) + PROBE_MARGIN_MS;
    const runs = runsOf([run('r1', { failureReason: null })]);
    expect(await advanceAccountPause(pauses, runs, await open(), clock)).toBeNull();
    expect((await pauses.active(KEY))._unsafeUnwrap()).toBeNull();
  });

  test('a probe whose run left its wait goes back to paused, and probes again', async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: null });
    clock = Date.parse(RESET) + PROBE_MARGIN_MS;
    await pauses.startProbe(KEY, 'r1');
    const runs = runsOf([run('r2'), run('r1', { state: 'failed' })]);
    const after = await advanceAccountPause(pauses, runs, await open(), clock);
    expect(after).toMatchObject({ state: 'paused', probeRunId: null });
    expect(await advanceAccountPause(pauses, runs, after!, clock)).toMatchObject({
      state: 'probing',
      probeRunId: 'r2',
    });
  });

  test('a probe that never answered is given up after its timeout', async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: null });
    clock = Date.parse(RESET) + PROBE_MARGIN_MS;
    await pauses.startProbe(KEY, 'r1');
    const runs = runsOf([run('r1', { failureReason: null })]);
    expect(
      await advanceAccountPause(pauses, runs, await open(), clock + PROBE_TIMEOUT_MS),
    ).toMatchObject({ state: 'probing' });
    expect(
      await advanceAccountPause(pauses, runs, await open(), clock + PROBE_TIMEOUT_MS + 1),
    ).toMatchObject({ state: 'paused' });
  });
});

describe("a member's pauses across their factories", () => {
  test("one factory's limit holds every factory of the same enabler, and no other member's", async () => {
    await pauses.noteLimit(KEY, { resetsAt: RESET, window: 'five_hour' });
    // Another factory of the same member, with no run of its own waiting.
    const other = runsOf([]);
    const holding = await superviseAccountPauses(pauses, other, 'u1', clock);
    expect(holding).toMatchObject({ state: 'paused', resetsAt: RESET });
    expect(accountLimitBlockedReason(holding!)).toContain(`${ACCOUNT_LIMIT_WAIT} `);
    expect(await superviseAccountPauses(pauses, other, 'u2', clock)).toBeNull();
  });
});
