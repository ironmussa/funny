/**
 * The run wake (openspec project-orchestrator-tools, D7): which events wake a
 * subscribed thread (pure, as a table), the subscription store's
 * compare-and-sets on the real migrated test DB, and the watcher phase: one
 * follow-up per idle thread listing every event, nothing mid-turn, once across
 * two server processes, the claim put back when the delivery fails.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import type { FactoryRunState } from '@funny/shared/contracts/factory';
import { err, ok, okAsync } from 'neverthrow';

import {
  readRunWakeEvents,
  runStateKey,
  wakeText,
  type WakeInputs,
} from '../../../services/factory/engine/factory-run-wake-events.js';
import {
  createRunWakeTools,
  wakeSubscribedThreads,
  type RunWakeDeps,
} from '../../../services/factory/engine/factory-run-wakes.js';
import {
  createFactoryRunsRepository,
  createRunWakesRepository,
  type FactoryRunView,
  type RunWakeSubscription,
  type RunWakesRepository,
} from '../../../services/factory/runs/index.js';
import { createFactorySettingsService } from '../../../services/factory/settings/index.js';
import { OWN_LINEAGE } from '../../../services/thread-lineage.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const T0 = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T10:05:00.000Z';

const run = (id: string, state: FactoryRunState, issueNumber: number | null = 12) => ({
  id,
  state,
  issueNumber,
});

const inputs = (over: Partial<WakeInputs>): WakeInputs => ({
  runs: [],
  runIds: null,
  seen: {},
  cursor: T0,
  gates: [],
  findings: [],
  ...over,
});

describe('readRunWakeEvents', () => {
  const cases: Array<[string, Partial<WakeInputs>, string[]]> = [
    ['merged', { runs: [run('r1', 'merged')], seen: { r1: 'live' } }, ['ended r1 merged']],
    ['no change', { runs: [run('r1', 'no_change')], seen: { r1: 'live' } }, ['ended r1 no_change']],
    ['failed', { runs: [run('r1', 'failed')], seen: { r1: 'live' } }, ['ended r1 failed']],
    ['stopped', { runs: [run('r1', 'stopped')], seen: { r1: 'live' } }, ['ended r1 stopped']],
    [
      'waits for a person',
      { runs: [run('r1', 'waiting_human')], seen: { r1: 'live' } },
      ['waits r1 waiting_human'],
    ],
    [
      'already seen waiting: nothing new',
      { runs: [run('r1', 'waiting_human')], seen: { r1: 'waits:waiting_human' } },
      [],
    ],
    ['still working: nothing', { runs: [run('r1', 'working')], seen: { r1: 'live' } }, []],
    [
      'gate opened after the cursor',
      {
        runs: [run('r1', 'reviewing')],
        seen: { r1: 'live' },
        gates: [{ runId: 'r1', stepId: 'confirm', openedAt: T1 }],
      },
      ['gate r1 confirm'],
    ],
    [
      'finding reported after the cursor',
      {
        runs: [run('r1', 'working')],
        seen: { r1: 'live' },
        findings: [{ id: 'f1', runId: 'r1', kind: 'bug', createdAt: T1 }],
      },
      ['finding r1 f1'],
    ],
    [
      'events before the cursor are not new',
      {
        runs: [run('r1', 'working')],
        seen: { r1: 'live' },
        gates: [{ runId: 'r1', stepId: 'confirm', openedAt: T0 }],
        findings: [{ id: 'f1', runId: 'r1', kind: 'bug', createdAt: '2026-12-18T09:00:00.000Z' }],
      },
      [],
    ],
    [
      'a run it does not cover',
      { runs: [run('r1', 'merged'), run('r2', 'merged')], runIds: ['r2'], seen: { r2: 'live' } },
      ['ended r2 merged'],
    ],
  ];
  for (const [name, over, expected] of cases) {
    test(name, () => {
      const { events } = readRunWakeEvents(inputs(over));
      const described = events.map((event) => {
        if (event.kind === 'gate') return `gate ${event.runId} ${event.stepId}`;
        if (event.kind === 'finding') return `finding ${event.runId} ${event.findingId}`;
        return `${event.kind} ${event.runId} ${event.state}`;
      });
      expect(described).toEqual(expected);
    });
  }

  test('the cursor moves to the latest event time, and seen holds every covered run', () => {
    const reading = readRunWakeEvents(
      inputs({
        runs: [run('r1', 'working'), run('r2', 'merged')],
        seen: { r1: 'live', r2: 'live' },
        findings: [{ id: 'f1', runId: 'r1', kind: 'bug', createdAt: T1 }],
      }),
    );
    expect(reading.cursor).toBe(T1);
    expect(reading.seen).toEqual({ r1: 'live', r2: 'ended:merged' });
  });

  test('the wake names runs by id and issue number, with no text from outside funny', () => {
    const text = wakeText(
      readRunWakeEvents(inputs({ runs: [run('r1', 'merged', 74)], seen: { r1: 'live' } })).events,
      49,
      null,
    );
    expect(text).toContain('run r1 (#74): ended, merged');
    expect(text).toContain('Wakes left on this subscription: 49.');
    expect(runStateKey('on_hold')).toBe('live');
  });
});

describe('run wakes', () => {
  let factoryId: string;
  let wakes: RunWakesRepository;
  let runs: FactoryRunView[];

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
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
    const settings = createFactorySettingsService();
    (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
    factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    wakes = createRunWakesRepository();
    const repo = createFactoryRunsRepository();
    runs = [];
    for (const issue of [12, 13, 14]) {
      runs.push(
        (
          await repo.start({ factoryId, issueNumber: issue, threadIds: [], state: 'working' })
        )._unsafeUnwrap(),
      );
    }
  });

  const subscribe = (threadId = 't-orch') =>
    wakes.subscribe({
      threadId,
      userId: 'alice',
      projectId: 'p1',
      factoryId,
      runIds: null,
      cursor: T0,
      seen: Object.fromEntries(runs.map((r) => [r.id, 'live'])),
      wakesLeft: 50,
      expiresAt: '2999-01-01T00:00:00.000Z',
    });

  function phase(over: Partial<RunWakeDeps> & { status?: string } = {}) {
    const delivered: Array<{ threadId: string; content: string }> = [];
    const deps: RunWakeDeps = {
      wakes,
      runs: () => okAsync(runs),
      gates: () => okAsync([]),
      findings: () => okAsync([]),
      threadState: async () => ({ status: over.status ?? 'completed', archived: false }),
      deliver: async (_user, threadId, content) => {
        delivered.push({ threadId, content });
        return ok(undefined);
      },
      releaseStaleClaims: async () => 0,
      now: () => Date.parse('2026-12-18T11:00:00.000Z'),
      ...over,
    };
    return { run: () => wakeSubscribedThreads(deps, factoryId), delivered };
  }

  test('subscribing again replaces the subscription', async () => {
    await subscribe();
    await wakes.subscribe({
      threadId: 't-orch',
      userId: 'alice',
      projectId: 'p1',
      factoryId,
      runIds: [runs[0]!.id, runs[1]!.id],
      cursor: T1,
      seen: {},
      wakesLeft: 5,
      expiresAt: '2999-01-01T00:00:00.000Z',
    });
    const stored = (await wakes.forFactory(factoryId))._unsafeUnwrap();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ runIds: [runs[0]!.id, runs[1]!.id], wakesLeft: 5 });
  });

  test('a lost compare-and-set writes nothing', async () => {
    await subscribe();
    const stale = { cursor: '2000-01-01T00:00:00.000Z', wakesLeft: 50 };
    expect(
      (await wakes.claim('t-orch', stale, { cursor: T1, wakesLeft: 49, seen: {} }))._unsafeUnwrap(),
    ).toBe(false);
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toMatchObject({
      cursor: T0,
      wakesLeft: 50,
    });
  });

  test('three runs that ended arrive in one follow-up', async () => {
    await subscribe();
    runs = runs.map((r, i) => ({ ...r, state: (['merged', 'failed', 'stopped'] as const)[i]! }));
    const { run: tick, delivered } = phase();
    expect((await tick()).delivered).toBe(1);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.content).toContain('3 event(s)');
    // Delivered once: the next tick finds nothing new.
    await tick();
    expect(delivered).toHaveLength(1);
    expect((await wakes.get('t-orch'))._unsafeUnwrap()?.wakesLeft).toBe(49);
  });

  test('nothing is delivered while the agent works; it arrives after the turn', async () => {
    await subscribe();
    runs = runs.map((r) => ({ ...r, state: 'merged' as const }));
    const busy = phase({ status: 'running' });
    expect((await busy.run()).waited).toBe(1);
    expect(busy.delivered).toEqual([]);
    const idle = phase();
    await idle.run();
    expect(idle.delivered).toHaveLength(1);
  });

  test('two server processes deliver it once', async () => {
    await subscribe();
    runs = runs.map((r) => ({ ...r, state: 'merged' as const }));
    const a = phase();
    const b = phase();
    await Promise.all([a.run(), b.run()]);
    expect(a.delivered.length + b.delivered.length).toBe(1);
  });

  test('a failed delivery puts the claim back, and the next tick delivers', async () => {
    await subscribe();
    runs = runs.map((r) => ({ ...r, state: 'merged' as const }));
    const offline = phase({ deliver: async () => err({ message: 'runner offline' }) });
    expect((await offline.run()).failed).toBe(1);
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toMatchObject({
      cursor: T0,
      wakesLeft: 50,
    });
    const online = phase();
    await online.run();
    expect(online.delivered).toHaveLength(1);
  });

  test('a thread whose worktree is gone is not asked again', async () => {
    await subscribe();
    runs = runs.map((r) => ({ ...r, state: 'merged' as const }));
    let asked = 0;
    const { run: tick } = phase({
      deliver: async () => {
        asked++;
        return err({ message: 'the runner answered 409', code: 'worktree-missing' });
      },
    });
    expect(await tick()).toMatchObject({ ended: 1, failed: 0, delivered: 0 });
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toBeNull();
    await tick();
    expect(asked).toBe(1);
  });

  test('a subscription past its lifetime ends even when its last wake cannot be delivered', async () => {
    await subscribe();
    const { run: tick } = phase({
      deliver: async () => err({ message: 'runner offline' }),
      now: () => Date.parse('2999-01-02T00:00:00.000Z'),
    });
    expect(await tick()).toMatchObject({ ended: 1, failed: 0 });
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toBeNull();
  });

  test('a subscription past its lifetime wakes once more, says it ended, and is gone', async () => {
    await wakes.subscribe({
      threadId: 't-orch',
      userId: 'alice',
      projectId: 'p1',
      factoryId,
      runIds: null,
      cursor: T0,
      seen: Object.fromEntries(runs.map((r) => [r.id, 'live'])),
      wakesLeft: 50,
      expiresAt: '2026-12-18T10:30:00.000Z',
    });
    const { run: tick, delivered } = phase();
    await tick();
    expect(delivered[0]!.content).toContain('reached its lifetime and ended');
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toBeNull();
  });

  test("an archived thread's subscription ends without a wake", async () => {
    await subscribe();
    runs = runs.map((r) => ({ ...r, state: 'merged' as const }));
    const { run: tick, delivered } = phase({
      threadState: async () => ({ status: 'completed', archived: true }),
    });
    await tick();
    expect(delivered).toEqual([]);
    expect((await wakes.get('t-orch'))._unsafeUnwrap()).toBeNull();
  });
});

describe('funny_factory_subscribe on the server', () => {
  const ownThread = {
    id: 't-orch',
    userId: 'alice',
    projectId: 'p1',
    isScratch: false,
    readOnly: false,
    runtime: 'local',
    source: 'web',
    lineage: OWN_LINEAGE,
  };

  function tools(over: { sandbox?: boolean; runtime?: string } = {}) {
    const subscribed: Array<Omit<RunWakeSubscription, 'createdAt'>> = [];
    const fakeWakes: Pick<RunWakesRepository, 'subscribe' | 'end'> = {
      subscribe: (sub) => {
        subscribed.push(sub);
        return okAsync({ ...sub, createdAt: T0 });
      },
      end: () => okAsync(true),
    };
    const runList: Array<Pick<FactoryRunView, 'id' | 'issueNumber' | 'state'>> = [
      { id: 'r1', issueNumber: 12, state: 'waiting_human' },
      { id: 'r2', issueNumber: 13, state: 'working' },
    ];
    return {
      subscribed,
      tools: createRunWakeTools({
        loadThread: async () => ({ ...ownThread, runtime: over.runtime ?? 'local' }),
        hasSteerShare: async () => false,
        sandboxThreadOfRunner: async () => (over.sandbox ? 't-orch' : null),
        factoryId: () => okAsync('fac-1'),
        runs: () => okAsync(runList),
        wakes: fakeWakes,
        now: () => Date.parse(T0),
      }),
    };
  }
  const request = { threadId: 't-orch', runnerId: 'r', runnerOwnerId: 'alice' };

  test('answers the covered runs that already wait, and starts from what they are now', async () => {
    const { tools: t, subscribed } = tools();
    const answer = (await t.subscribe(request, {}))._unsafeUnwrap();
    expect(answer.alreadyWaiting).toEqual([
      { runId: 'r1', issueNumber: 12, state: 'waiting_human' },
    ]);
    expect(answer.wakes).toBe(50);
    expect(subscribed[0]).toMatchObject({
      cursor: T0,
      seen: { r1: 'waits:waiting_human', r2: 'live' },
      runIds: null,
    });
  });

  test('a sandbox thread is refused', async () => {
    const { tools: t, subscribed } = tools({ sandbox: true, runtime: 'sandbox' });
    expect((await t.subscribe(request, {}))._unsafeUnwrapErr().message).toMatch(/sandbox/);
    expect(subscribed).toEqual([]);
  });

  test('a run of another factory is refused by id', async () => {
    const { tools: t } = tools();
    expect((await t.subscribe(request, { runIds: ['nope'] }))._unsafeUnwrapErr().kind).toBe(
      'not-found',
    );
  });
});
