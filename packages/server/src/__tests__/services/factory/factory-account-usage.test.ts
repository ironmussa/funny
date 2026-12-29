/**
 * The account usage a factory's admissions look at (issue #799): what is kept
 * of an `agent:account` event, and which readings hold, on the real migrated
 * test DB.
 */
import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { JsonValue } from '@funny/shared/json';

import { log } from '../../../lib/logger.js';
import {
  createProfile,
  setProjectBinding,
} from '../../../services/agent-execution-profile-repository.js';
import {
  accountUsageHold,
  MAX_USAGE_READING_AGE_MS,
} from '../../../services/factory/engine/factory-account-usage.js';
import { accountUsageOf, recordAccountUsage } from '../../../services/factory/runs/index.js';
import { recordProxiedUsage } from '../../../services/llm-proxy/anthropic-usage.js';
import { accountEvent, sendAccountEvent } from '../../helpers/account-usage-event.js';
import { createTestDb, seedProject, seedThread, seedUser } from '../../helpers/test-db.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-27T12:00:00.000Z');
const RESET = '2026-12-27T14:00:00.000Z';
const FACTORY = { projectId: 'p1', userId: 'alice', enabled: true, usageHoldPercent: 90 };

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
  seedUser(testDb.db, 'alice');
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
});

const stored = async (userId = 'alice') => (await accountUsageOf(userId))._unsafeUnwrap();
const record = (data: JsonValue | undefined, at = NOW) =>
  recordAccountUsage('alice', data, undefined, at);
const hold = (at = NOW, factory = FACTORY) => accountUsageHold(factory, at.getTime());

describe('the usage reading of an agent:account event', () => {
  test("is kept for the runner's user, whatever user the event names", async () => {
    await sendAccountEvent('alice', accountEvent(42, RESET, { userId: 'bob' }), {
      occurredAt: new Date('2026-12-27T10:00:00.000Z'),
    });
    expect(await stored()).toEqual([
      {
        provider: 'claude',
        profileId: null,
        utilization: 42,
        resetsAt: RESET,
        readAt: '2026-12-27T10:00:00.000Z',
      },
    ]);
    expect(await stored('bob')).toEqual([]);
  });

  test('is not kept of another event, nor of a thread the runner may not act on', async () => {
    await sendAccountEvent('alice', accountEvent(95, RESET), { eventType: 'agent:result' });
    await sendAccountEvent('alice', accountEvent(95, RESET), { authorized: false });
    expect(await stored()).toEqual([]);
  });

  test("is not taken from a sandbox, whose usage comes from the provider's answers", async () => {
    await sendAccountEvent('alice', accountEvent(95, RESET), { sandbox: true });
    expect(await stored()).toEqual([]);

    seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
    await recordProxiedUsage(
      { userId: 'alice', threadId: 't1' },
      { utilization: 91, resetsAt: RESET },
    );
    expect(await stored()).toMatchObject([
      { provider: 'claude', profileId: null, utilization: 91, resetsAt: RESET },
    ]);
  });

  test('of one profile does not replace the one of another, nor of another provider', async () => {
    await record(accountEvent(10, RESET));
    await record(accountEvent(20, RESET, { profileId: 'work' }));
    await record(accountEvent(30, RESET, { provider: 'codex' }));
    await record(accountEvent(40, RESET, { profileId: 'work' }), new Date(NOW.getTime() + 1));
    const byLogin = (await stored()).map((r) => [r.provider, r.profileId, r.utilization]);
    expect(byLogin.sort()).toEqual([
      ['claude', null, 10],
      ['claude', 'work', 40],
      ['codex', null, 30],
    ]);
  });

  test('that arrives late does not replace a newer one, and one from the future counts as now', async () => {
    const seconds = (iso: string) => ({ seconds: String(Date.parse(iso) / 1000), nanos: 0 });
    await recordAccountUsage(
      'alice',
      accountEvent(50, RESET),
      seconds('2026-12-27T11:00:00Z'),
      NOW,
    );
    await recordAccountUsage(
      'alice',
      accountEvent(99, RESET),
      seconds('2026-12-27T09:00:00Z'),
      NOW,
    );
    expect((await stored())[0]).toMatchObject({ utilization: 50 });
    await recordAccountUsage(
      'alice',
      accountEvent(60, RESET),
      seconds('2027-01-01T00:00:00Z'),
      NOW,
    );
    expect((await stored())[0]).toMatchObject({ utilization: 60, readAt: NOW.toISOString() });
  });

  test.each([
    ['no payload', undefined],
    ['no provider', accountEvent(95, RESET, { provider: null })],
    ['no usage', accountEvent(95, RESET, { usage: null })],
    ['windows that are no list', accountEvent(95, RESET, { usage: { windows: 'x' } })],
    ['a usage that is no number', accountEvent('95' as never, RESET)],
    ['a negative usage', accountEvent(-1, RESET)],
    ['a reset that is no date', accountEvent(95, 'soon')],
  ])('with %s is ignored and keeps the last one', async (_name, data) => {
    await record(accountEvent(12, RESET));
    await record(data, new Date(NOW.getTime() + 1000));
    expect((await stored()).map((r) => r.utilization)).toEqual([12]);
  });

  test('that cannot be stored is logged and does not fail the event', async () => {
    testDb.sqlite.exec('DROP TABLE factory_account_usage');
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    try {
      await sendAccountEvent('alice', accountEvent(95, RESET));
      expect(await hold()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the hold', () => {
  test.each([
    [90, true],
    [100, true],
    [89.9, false],
  ])('a usage of %p %% with a threshold of 90: %p', async (utilization, holds) => {
    await record(accountEvent(utilization, RESET));
    expect(await hold()).toEqual(holds ? { utilization, threshold: 90, resetsAt: RESET } : null);
  });

  test('nothing is held without a reading, with an unknown usage, or by another window', async () => {
    expect(await hold()).toBeNull();
    await record(accountEvent(null, RESET));
    expect(await hold()).toBeNull();
    const windows = ['seven_day', 'seven_day_opus', 'extra'].map((key) => ({
      key,
      utilization: 100,
      resetsAt: RESET,
    }));
    await record(accountEvent(null, null, { usage: { windows } }));
    expect(await hold()).toBeNull();
  });

  test('it ends when the window resets', async () => {
    await record(accountEvent(95, RESET));
    expect(await hold(new Date(Date.parse(RESET) - 1))).not.toBeNull();
    expect(await hold(new Date(RESET))).toBeNull();
  });

  test('without a reset time it ends once the reading is older than the window', async () => {
    expect(MAX_USAGE_READING_AGE_MS).toBe(5 * HOUR);
    await record(accountEvent(95, null));
    expect(await hold(new Date(NOW.getTime() + 5 * HOUR))).toMatchObject({ resetsAt: null });
    expect(await hold(new Date(NOW.getTime() + 5 * HOUR + 1))).toBeNull();
  });

  test('a paused factory has no hold to show', async () => {
    await record(accountEvent(95, RESET));
    expect(await hold(NOW, { ...FACTORY, enabled: false })).toBeNull();
  });

  test('the threshold of the factory decides', async () => {
    await record(accountEvent(95, RESET));
    expect(await hold(NOW, { ...FACTORY, usageHoldPercent: 96 })).toBeNull();
    expect(await hold(NOW, { ...FACTORY, usageHoldPercent: 95 })).not.toBeNull();
  });

  test("only the login the project's agents use counts", async () => {
    const work = await createProfile('alice', {
      name: 'work',
      provider: 'claude',
      config: { claude: { configDir: '/tmp/work' } },
    });
    await record(accountEvent(95, RESET, { profileId: work.id }));
    expect(await hold()).toBeNull();
    await setProjectBinding('p1', 'alice', work.id);
    expect(await hold()).not.toBeNull();
    // The default login is not the project's any more; another provider's still is.
    await record(accountEvent(5, RESET, { profileId: work.id }), new Date(NOW.getTime() + 1));
    await record(accountEvent(95, RESET));
    expect(await hold()).toBeNull();
    await record(accountEvent(95, RESET, { provider: 'codex' }));
    expect(await hold()).not.toBeNull();
  });

  test('of two logins at the threshold, the last to reset is named', async () => {
    const LATER = '2026-12-27T16:00:00.000Z';
    await record(accountEvent(95, LATER));
    await record(accountEvent(99, RESET, { provider: 'codex' }));
    expect(await hold()).toMatchObject({ utilization: 95, resetsAt: LATER });
  });
});
