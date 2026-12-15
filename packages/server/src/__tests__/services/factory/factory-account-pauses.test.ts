/**
 * The account-limit pause store (openspec factory-account-limit-pause, D3):
 * every row of the transition table, on the real migrated test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import {
  createAccountPausesRepository,
  type AccountPausesRepository,
} from '../../../services/factory/runs/index.js';
import { createTestDb } from '../../helpers/test-db.js';

const KEY = { userId: 'u1', provider: 'claude' };
const T1 = '2026-12-15T19:40:00.000Z';
const T2 = '2026-12-15T23:00:00.000Z';

let clock: Date;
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
  clock = new Date('2026-12-15T15:00:00.000Z');
  pauses = createAccountPausesRepository({ now: () => clock });
});

const active = async () => (await pauses.active(KEY))._unsafeUnwrap();

describe('account-limit pauses', () => {
  test('the limit seen opens a paused pause with its reset', async () => {
    expect(
      (await pauses.noteLimit(KEY, { resetsAt: T1, window: 'five_hour' }))._unsafeUnwrap(),
    ).toBe('opened');
    expect(await active()).toMatchObject({
      state: 'paused',
      resetsAt: T1,
      window: 'five_hour',
      openedAt: clock.toISOString(),
    });
    // Another account is not paused.
    expect((await pauses.active({ userId: 'u2', provider: 'claude' }))._unsafeUnwrap()).toBeNull();
  });

  test('a later reset extends the pause; an earlier or unknown one never shortens it', async () => {
    await pauses.noteLimit(KEY, { resetsAt: T1, window: 'five_hour' });
    expect(
      (await pauses.noteLimit(KEY, { resetsAt: T2, window: 'seven_day' }))._unsafeUnwrap(),
    ).toBe('extended');
    expect(await active()).toMatchObject({ resetsAt: T2, window: 'seven_day' });

    clock = new Date('2026-12-15T16:00:00.000Z');
    expect(
      (await pauses.noteLimit(KEY, { resetsAt: T1, window: 'five_hour' }))._unsafeUnwrap(),
    ).toBe('unchanged');
    expect((await pauses.noteLimit(KEY, { resetsAt: null, window: null }))._unsafeUnwrap()).toBe(
      'unchanged',
    );
    // Still the later reset, but the limit was seen now.
    expect(await active()).toMatchObject({ resetsAt: T2, updatedAt: clock.toISOString() });
  });

  test('a known reset replaces an unknown one', async () => {
    await pauses.noteLimit(KEY, { resetsAt: null, window: null });
    expect(
      (await pauses.noteLimit(KEY, { resetsAt: T1, window: 'five_hour' }))._unsafeUnwrap(),
    ).toBe('extended');
    expect((await active())?.resetsAt).toBe(T1);
  });

  test('only one probe starts, and only from paused', async () => {
    expect((await pauses.startProbe(KEY, 'r1'))._unsafeUnwrap()).toBe(false);
    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    expect((await pauses.startProbe(KEY, 'r1'))._unsafeUnwrap()).toBe(true);
    expect((await pauses.startProbe(KEY, 'r2'))._unsafeUnwrap()).toBe(false);
    expect(await active()).toMatchObject({
      state: 'probing',
      probeRunId: 'r1',
      probeStartedAt: clock.toISOString(),
    });
  });

  test('the probe hitting the limit pauses again with the new reset', async () => {
    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    await pauses.startProbe(KEY, 'r1');
    // Another run is not the probe.
    expect(
      (await pauses.probeHitLimit(KEY, 'r2', { resetsAt: T2, window: null }))._unsafeUnwrap(),
    ).toBe(false);
    expect(
      (await pauses.probeHitLimit(KEY, 'r1', { resetsAt: T2, window: null }))._unsafeUnwrap(),
    ).toBe(true);
    expect(await active()).toMatchObject({
      state: 'paused',
      resetsAt: T2,
      probeRunId: null,
      probeStartedAt: null,
    });
    // From paused, a probe cannot hit the limit.
    expect(
      (await pauses.probeHitLimit(KEY, 'r1', { resetsAt: T2, window: null }))._unsafeUnwrap(),
    ).toBe(false);
  });

  test('a probe that left its wait goes back to paused, keeping the reset', async () => {
    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    await pauses.startProbe(KEY, 'r1');
    expect((await pauses.probeLost(KEY, 'r2'))._unsafeUnwrap()).toBe(false);
    expect((await pauses.probeLost(KEY, 'r1'))._unsafeUnwrap()).toBe(true);
    expect(await active()).toMatchObject({ state: 'paused', resetsAt: T1, probeRunId: null });
  });

  test('the probe passing lifts the pause, only from probing and only for the probe', async () => {
    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    expect((await pauses.probePassed(KEY, 'r1'))._unsafeUnwrap()).toBe(false);
    await pauses.startProbe(KEY, 'r1');
    expect((await pauses.probePassed(KEY, 'r2'))._unsafeUnwrap()).toBe(false);
    expect((await pauses.probePassed(KEY, 'r1'))._unsafeUnwrap()).toBe(true);
    expect(await active()).toBeNull();
  });

  test('Resume now lifts from paused and from probing', async () => {
    expect((await pauses.resume(KEY))._unsafeUnwrap()).toBe(false);
    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    expect((await pauses.resume(KEY))._unsafeUnwrap()).toBe(true);
    expect(await active()).toBeNull();

    await pauses.noteLimit(KEY, { resetsAt: T1, window: null });
    await pauses.startProbe(KEY, 'r1');
    expect((await pauses.resume(KEY))._unsafeUnwrap()).toBe(true);
    expect(await active()).toBeNull();
  });
});
