/**
 * The line of a sandbox connection (openspec factory-sandbox-capacity), with the
 * real queue, store, control and provisioning on a migrated database, the fake
 * provider's plan, and a clock the test moves.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { createRunnerTemplateManager, resolveRunnerBuild } from '@funny/sandbox';
import {
  createFakeSandboxProvider,
  type FakePlan,
  type FakeSandboxProvider,
} from '@funny/sandbox/providers/fake';
import { createMemoryTemplateLedger, expectOk } from '@funny/sandbox/testing';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db, setConnection } from '../../../db/index.js';
import {
  infraConnections,
  jobs,
  sandboxCapacity,
  sandboxQueue,
  threads,
} from '../../../db/schema.js';
import { cancelWaitingSandbox } from '../../../services/thread-sandboxes/sandbox-cancel.js';
import { createSandboxGate } from '../../../services/thread-sandboxes/sandbox-gate.js';
import {
  sandboxQueueStore,
  type SandboxQueuePayload,
} from '../../../services/thread-sandboxes/sandbox-queue.js';
import { createSandboxReclaimer } from '../../../services/thread-sandboxes/sandbox-reclaimer.js';
import { createThreadSandboxControl } from '../../../services/thread-sandboxes/thread-sandbox-control.js';
import { createThreadSandboxService } from '../../../services/thread-sandboxes/thread-sandbox-service.js';
import { sqlThreadSandboxStore } from '../../../services/thread-sandboxes/thread-sandbox-store.js';
import { buildThreadSandboxRow } from '../../helpers/builders-services.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

const build = expectOk(resolveRunnerBuild({ FUNNY_BUILD_COMMIT: 'c'.repeat(40) }));
const OWNER = 'alice';
const CONN = 'conn-1';

let testDb: ReturnType<typeof createTestDb>;

beforeEach(() => {
  testDb = createTestDb();
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: OWNER });
});

afterEach(() => testDb.sqlite.close());

async function connect(maxMachines: number | null, id = CONN): Promise<void> {
  await db.insert(infraConnections).values({
    id,
    userId: OWNER,
    provider: 'fake',
    label: id,
    credentialEnc: 'x',
    maxMachines,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
}

/** Virtual time: `run` fires the timers the gate asks for until none is left. */
function clock() {
  let now = Date.now();
  let next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    schedule: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return () => void timers.delete(id);
    },
    fireNext(): boolean {
      const [first] = [...timers.entries()].sort(([, a], [, b]) => a.at - b.at);
      if (!first) return false;
      timers.delete(first[0]);
      now = Math.max(now, first[1].at);
      first[1].fn();
      return true;
    },
  };
}

interface World {
  /** Whether agents end as soon as they got their message (default), or keep working. */
  agentsFinish?: boolean;
  backupFails?: boolean;
  provider?: FakeSandboxProvider;
  time?: ReturnType<typeof clock>;
}

function world(plan: FakePlan, opts: World = {}) {
  const time = opts.time ?? clock();
  const provider =
    opts.provider ?? createFakeSandboxProvider('fake-valid', { plan, now: time.now });
  const delivered: string[] = [];
  const bodies: Array<{ threadId: string; contents: string[] }> = [];
  const failed: Array<{ threadId: string; phase: string; kind: string }> = [];
  const replaced: string[] = [];
  const steps: string[] = [];
  let mostRunning = 0;

  const running = () =>
    [...provider.sandboxes.values()].filter((s) => s.state === 'running').length;
  const setThread = (threadId: string, status: string) =>
    db
      .update(threads)
      .set({ status, updatedAt: new Date(time.now()).toISOString() })
      .where(eq(threads.id, threadId));

  const shared = {
    connections: {
      providerFor: (userId: string, id: string) =>
        userId === OWNER
          ? okAsync({ connectionId: id, provider })
          : errAsync({ kind: 'not-found' as const, message: id }),
    },
    sandboxRunnerIdForThread: async (threadId: string) => `runner-${threadId}`,
    presence: { isAvailable: async () => true },
    store: sqlThreadSandboxStore,
    revokeRunners: async () => {},
    sleep: async () => {},
    pollMs: 1,
  };
  const service = createThreadSandboxService({
    ...shared,
    templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
    build,
    runnerLink: { kind: 'direct', serverUrl: 'https://funny.example' },
    issueToken: ({ threadId }) => okAsync({ token: `rprov_${threadId}` }),
    activities: {
      trackServerActivity: async (_spec, run) =>
        run({
          id: 'a1',
          step: () => {},
          effect: () => {},
          succeed: () => {},
          fail: () => {},
          settled: async () => {},
        }),
    },
  });
  const control = createThreadSandboxControl(shared);
  const reclaimer = createSandboxReclaimer({
    now: time.now,
    backup: ({ threadId }) => {
      steps.push(`copy ${threadId}`);
      return opts.backupFails ? errAsync('no copy') : okAsync(undefined);
    },
    control: {
      stop: (threadId, guard) => {
        steps.push(`stop ${threadId}`);
        return control.stop(threadId, guard);
      },
    },
  });
  const gate = createSandboxGate({
    queue: sandboxQueueStore,
    store: sqlThreadSandboxStore,
    control,
    now: time.now,
    schedule: time.schedule,
    startCreate: async (entry) =>
      service.start({
        userId: entry.userId,
        threadId: entry.threadId,
        connectionId: entry.connectionId,
      }),
    starter: {
      markWaiting: async (threadId) => void (await setThread(threadId, 'setting_up')),
      deliver: async ({ threadId, payload }) => {
        mostRunning = Math.max(mostRunning, running());
        delivered.push(threadId);
        const all = [...(payload.message ? [payload.message] : []), ...(payload.others ?? [])];
        bodies.push({ threadId, contents: all.map((b) => b.content) });
        await setThread(threadId, opts.agentsFinish === false ? 'running' : 'completed');
      },
      fail: async ({ threadId }, phase, error) => {
        failed.push({ threadId, phase, kind: error.kind });
        await setThread(threadId, 'failed');
      },
      replace: async ({ threadId }) => void replaced.push(threadId),
    },
    reclaim: async (connectionId, count) => {
      const stopped = await reclaimer.reclaim(connectionId, count);
      if (stopped > 0) await gate.machineFreed(connectionId);
      return stopped;
    },
  });

  return {
    gate,
    provider,
    control,
    service,
    time,
    delivered,
    bodies,
    failed,
    replaced,
    steps,
    setThread,
    mostRunning: () => mostRunning,
    /** A new thread asks for its sandbox. */
    async ask(
      threadId: string,
      thread: { title?: string; source?: string } = {},
      payload: SandboxQueuePayload = { message: { content: threadId } },
      connectionId = CONN,
    ) {
      seedThread(testDb.db, {
        id: threadId,
        projectId: 'p1',
        userId: OWNER,
        status: 'setting_up',
        ...thread,
      });
      expectOk(await service.enqueue({ userId: OWNER, threadId, connectionId }));
      expectOk(
        await sandboxQueueStore.enqueue({
          threadId,
          connectionId,
          userId: OWNER,
          kind: 'create',
          payload,
          now: time.now(),
        }),
      );
      time.advance(1);
    },
    /** Let everything that can happen happen, up to `forMs` of virtual time. */
    async run(forMs = 60 * 60_000) {
      const end = time.now() + forMs;
      gate.poke(CONN);
      await gate.settled();
      while (time.now() < end && time.fireNext()) await gate.settled();
    },
  };
}

const stateOf = async (threadId: string) =>
  expectOk(await sqlThreadSandboxStore.get(threadId))?.state;
const inLine = async () => (await db.select().from(sandboxQueue)).map((row) => row.threadId);

describe('claiming a place', () => {
  test('two servers never give the last one twice', async () => {
    await connect(1);
    const w = world({}, { agentsFinish: false });
    for (const id of ['a', 'b', 'c']) await w.ask(id, { title: 'chat', source: 'web' });
    const claims = await Promise.all(
      Array.from({ length: 6 }, () => sandboxQueueStore.claimNext(CONN, w.time.now())),
    );
    const kinds = claims.map((claim) => expectOk(claim).kind);
    expect(kinds.filter((kind) => kind === 'granted')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'full')).toHaveLength(5);
    expect(await Promise.all(['a', 'b', 'c'].map(stateOf))).toEqual([
      'provisioning',
      'queued',
      'queued',
    ]);
  });

  test('two servers working one line start each thread once', async () => {
    await connect(null);
    const time = clock();
    const one = world({}, { time });
    const two = world({}, { time, provider: one.provider });
    for (let i = 0; i < 8; i++) await one.ask(`t${i}`);
    two.gate.poke(CONN);
    await one.run();
    await two.run();
    const all = [...one.delivered, ...two.delivered];
    expect(all.sort()).toEqual(Array.from({ length: 8 }, (_, i) => `t${i}`));
    expect(one.provider.sandboxes.size).toBe(8);
  });

  test('a start replaced by a retry leaves the retry its machine and its message', async () => {
    await connect(null);
    const w = world({}, { agentsFinish: false });
    await w.ask('a', {}, { message: { content: 'first' } });
    // Another server stops the thread and retries it while its machine is being made.
    const { create } = w.provider;
    w.provider.create = (request) => {
      w.provider.create = create;
      return create(request).andThen((handle) =>
        ResultAsync.fromSafePromise(
          (async () => {
            expectOk(await sandboxQueueStore.take('a'));
            await sqlThreadSandboxStore.transition('a', 'FAIL', { error: 'stopped' });
            const retry = { userId: OWNER, threadId: 'a', connectionId: CONN };
            expectOk(await w.service.enqueue(retry));
            const payload = { message: { content: 'again' } };
            expectOk(await sandboxQueueStore.enqueue({ ...retry, kind: 'create', payload }));
            return handle;
          })(),
        ),
      );
    };
    await w.run(60_000);

    expect(w.failed).toEqual([]);
    expect(w.bodies).toEqual([{ threadId: 'a', contents: ['again'] }]);
    const row = expectOk(await sqlThreadSandboxStore.get('a'));
    expect(row).toMatchObject({ state: 'running', generation: 1 });
    // The machine of the replaced start is gone; the row names the only one left.
    expect([...w.provider.sandboxes.keys()]).toEqual([row!.sandboxId!]);
  });

  test("a connection's machines do not count against another's", async () => {
    await connect(1);
    await connect(1, 'conn-2');
    const w = world({}, { agentsFinish: false });
    await w.ask('a');
    await w.ask('b', {}, { message: { content: 'b' } }, 'conn-2');
    w.gate.poke('conn-2');
    await w.run(60_000);
    expect(w.delivered.sort()).toEqual(['a', 'b']);
  });
});

describe('waiting', () => {
  test('30 threads on a ceiling of 10 all finish, and never more than 10 run', async () => {
    await connect(10);
    const w = world({ maxRunning: 10 });
    for (let i = 0; i < 30; i++) await w.ask(`t${i}`);
    await w.run();
    expect(new Set(w.delivered).size).toBe(30);
    expect(w.delivered).toHaveLength(30);
    expect(w.failed).toEqual([]);
    expect(w.mostRunning()).toBeLessThanOrEqual(10);
    expect(w.provider.refusals).toEqual([]);
    expect(await inLine()).toEqual([]);
  });

  test.each([50, null])(
    'a maximum above the plan (%p) fails no thread: refused ones wait',
    async (max) => {
      await connect(max);
      const w = world({ maxRunning: 3 });
      for (let i = 0; i < 12; i++) await w.ask(`t${i}`);
      await w.run();
      expect(new Set(w.delivered).size).toBe(12);
      expect(w.failed).toEqual([]);
      expect(w.provider.refusals).toContain('full');
      expect(w.mostRunning()).toBeLessThanOrEqual(3);
    },
  );

  test('a billing problem fails the thread and does not wait', async () => {
    await connect(10);
    const w = world({});
    await w.ask('a');
    const create = w.provider.create;
    Object.assign(w.provider, {
      create: () => errAsync({ kind: 'quota' as const, message: 'no credit' }),
    });
    await w.run();
    Object.assign(w.provider, { create });
    expect(w.failed).toEqual([{ threadId: 'a', phase: 'setup', kind: 'sandbox' }]);
    expect(await stateOf('a')).toBe('failed');
    expect(await inLine()).toEqual([]);
  });

  test('a restart loses no waiting thread', async () => {
    await connect(1);
    const before = world({}, { agentsFinish: false });
    await before.ask('a');
    await before.ask('b');
    await before.run(60_000);
    expect(before.delivered).toEqual(['a']);
    before.gate.stop();

    const after = world({}, { time: before.time, provider: before.provider });
    await after.setThread('a', 'completed');
    await after.gate.pass();
    await after.run();
    expect(after.bodies).toEqual([{ threadId: 'b', contents: ['b'] }]);
  });

  test('a request a dead server left half recorded is failed, so it can be tried again', async () => {
    await connect(1);
    const w = world({});
    await w.ask('a');
    expectOk(await sandboxQueueStore.take('a'));
    await w.gate.pass();
    expect(await stateOf('a')).toBe('queued');
    w.time.advance(120_000);
    await w.gate.pass();
    expect(await stateOf('a')).toBe('failed');
    expect(w.failed.map((f) => f.threadId)).toEqual(['a']);
  });

  test('a removed connection fails what waited for it', async () => {
    await connect(1);
    const w = world({});
    await w.ask('a');
    await db.delete(infraConnections);
    await w.run();
    expect(w.failed).toEqual([{ threadId: 'a', phase: 'setup', kind: 'connection' }]);
    expect(await inLine()).toEqual([]);
  });

  test('a stopped thread leaves the line and never starts', async () => {
    await connect(1);
    const w = world({});
    await w.ask('a');
    expect(await cancelWaitingSandbox('a')).toBe(true);
    expect(await cancelWaitingSandbox('a')).toBe(false);
    await w.run();
    expect(w.delivered).toEqual([]);
    expect(w.provider.sandboxes.size).toBe(0);
    expect(await stateOf('a')).toBe('failed');
  });
});

describe('waking', () => {
  /** `a` sleeps, `b` holds the only place. */
  async function fullWithSleeper() {
    await connect(1);
    const w = world({ maxRunning: 1 }, { agentsFinish: false });
    await w.ask('a');
    await w.run(10_000);
    expectOk(await w.control.stop('a'));
    await w.setThread('a', 'completed');
    await w.ask('b');
    await w.run(10_000);
    expect(w.delivered).toEqual(['a', 'b']);
    return w;
  }
  const wake = (w: ReturnType<typeof world>) =>
    w.gate.wake('a', { fromPerson: true, signal: AbortSignal.timeout(5_000) });

  test('messages to a sleeping sandbox are kept while full, joined, and delivered once', async () => {
    const w = await fullWithSleeper();
    const refused = await wake(w);
    expect(refused.isErr() && refused.error.kind).toBe('waiting');
    expect(await stateOf('a')).toBe('stopped');
    for (const content of ['first', 'second']) {
      const message = { content, savedMessageId: `m-${content}` };
      expectOk(await w.gate.leaveMessage('a', OWNER, { message }, { fromPerson: true }));
    }
    const others = [{ content: 'from the factory' }];
    expectOk(await w.gate.leaveMessage('a', OWNER, { others }, { fromPerson: false }));
    await w.run(30_000);
    expect(w.delivered).toEqual(['a', 'b']);

    await w.setThread('b', 'completed');
    await w.run();
    expect(w.bodies.at(-1)).toEqual({
      threadId: 'a',
      contents: ['first\n\nsecond', 'from the factory'],
    });
    expect(w.delivered).toEqual(['a', 'b', 'a']);
  });

  test("another user's sandbox takes no message", async () => {
    const w = await fullWithSleeper();
    const left = await w.gate.leaveMessage('a', 'mallory', {}, { fromPerson: true });
    expect(left.isErr()).toBe(true);
    expect(await inLine()).toEqual([]);
  });

  test('a wake the provider refuses leaves the machine asleep, and waits', async () => {
    const w = await fullWithSleeper();
    await db.update(infraConnections).set({ maxMachines: 5 });
    w.time.advance(60_000);
    const refused = await wake(w);
    expect(refused.isErr() && refused.error.kind).toBe('waiting');
    expect(await stateOf('a')).toBe('stopped');
    const [capacity] = await db.select().from(sandboxCapacity);
    expect(capacity).toMatchObject({ blockedBy: 'full' });
  });

  test('a message whose machine is gone asks for a new one', async () => {
    const w = await fullWithSleeper();
    const row = expectOk(await sqlThreadSandboxStore.get('a'));
    w.provider.expire(row!.sandboxId!);
    const message = { content: 'go on' };
    expectOk(await w.gate.leaveMessage('a', OWNER, { message }, { fromPerson: true }));
    await w.setThread('b', 'completed');
    await w.run();
    expect(w.replaced).toEqual(['a']);
    expect(w.failed).toEqual([]);
  });
});

describe('order and reserve', () => {
  test('a review goes before a new issue that waited longer', async () => {
    await connect(2);
    const w = world({}, { agentsFinish: false });
    await w.ask('impl', { title: '[Factory] #1 One', source: 'factory' });
    await w.run(10_000);
    await w.ask('new', { title: '[Factory] #2 Two', source: 'factory' });
    await w.ask('review', { title: '[Factory review] #1 One', source: 'factory' });
    await w.run(30_000);
    expect(w.delivered).toEqual(['impl', 'review']);
    expect(await inLine()).toEqual(['new']);
  });

  test('a connection full of implementers still reviews and follows up every run', async () => {
    await connect(10);
    const w = world({ maxRunning: 10 }, { agentsFinish: false });
    const issues = Array.from({ length: 15 }, (_, i) => i);
    for (const i of issues) {
      await w.ask(`impl-${i}`, { title: `[Factory] #${i} Issue`, source: 'factory' });
    }
    await w.run(60_000);
    // One place in ten is not for new runs.
    expect(w.delivered).toHaveLength(9);

    const working = [...w.delivered];
    for (const id of working) {
      await w.ask(`review-${id}`, { title: '[Factory review] #1 Issue', source: 'factory' });
    }
    await w.run(60_000);
    expect(w.delivered.filter((id) => id.startsWith('review-'))).toHaveLength(1);
    // Each finished review lets the next one in, before any new issue.
    for (let i = 0; i < working.length; i++) {
      await w.setThread(w.delivered.at(-1)!, 'completed');
      await w.run(120_000);
    }
    const reviews = w.delivered.filter((id) => id.startsWith('review-'));
    expect(new Set(reviews).size).toBe(working.length);
    expect(w.failed).toEqual([]);
  });
});

describe('machines nobody uses', () => {
  test('are copied, then stopped, for waiting work; a working agent never is', async () => {
    await connect(2);
    const w = world({}, { agentsFinish: false });
    await w.ask('idle');
    await w.ask('working');
    await w.run(10_000);
    await w.setThread('idle', 'completed');
    await w.ask('next');
    await w.run(5 * 60_000);
    expect(w.steps).toEqual(['copy idle', 'stop idle']);
    expect(w.delivered).toEqual(['idle', 'working', 'next']);
    expect(await stateOf('working')).toBe('running');
    expect(await stateOf('idle')).toBe('stopped');
  });

  test('stay up when nothing waits, when their work cannot be copied, or while a command runs', async () => {
    await connect(1);
    const w = world({}, { agentsFinish: true, backupFails: true });
    await w.ask('a');
    await w.run();
    expect(w.steps).toEqual([]);

    await w.ask('b');
    await w.run(5 * 60_000);
    expect(new Set(w.steps)).toEqual(new Set(['copy a']));
    expect(await stateOf('a')).toBe('running');

    w.steps.length = 0;
    w.time.advance(10 * 60_000);
    const at = new Date(w.time.now()).toISOString();
    await db.insert(jobs).values({
      id: 'j1',
      threadId: 'a',
      userId: OWNER,
      command: 'bun test',
      logPath: '/l',
      exitPath: '/e',
      startedAt: at,
      updatedAt: at,
    });
    await w.run(5 * 60_000);
    expect(w.steps).toEqual([]);
  });
});

describe('pace', () => {
  test('200 threads on a plan of 50 starts a minute all start, over several minutes', async () => {
    await connect(null);
    const w = world({ startsPerMinute: 50 }, { agentsFinish: false });
    const from = w.time.now();
    for (let i = 0; i < 200; i++) await w.ask(`t${i}`);
    await w.run();
    expect(new Set(w.delivered).size).toBe(200);
    expect(w.delivered).toHaveLength(200);
    expect(w.failed).toEqual([]);
    const took = w.provider.starts.at(-1)! - from;
    expect(took).toBeGreaterThan(3 * 60_000);
    expect(took).toBeLessThan(12 * 60_000);
  }, 30_000);

  test('a daily limit holds the line for as long as the provider asks, with its reason', async () => {
    await connect(null);
    const w = world({});
    await w.ask('a');
    const create = w.provider.create;
    Object.assign(w.provider, {
      create: () =>
        errAsync({
          kind: 'rate-limited' as const,
          message: 'starts_per_day',
          retryAfterMs: 3 * 60 * 60_000,
        }),
    });
    await w.run(60_000);
    Object.assign(w.provider, { create });
    const [held] = await db.select().from(sandboxCapacity);
    expect(held).toMatchObject({ blockedBy: 'pace', blockedReason: 'starts_per_day' });
    // A limit per day says nothing about the pace per minute.
    expect(held.startsPerMinute).toBeGreaterThanOrEqual(30);
    expect(w.failed).toEqual([]);
    await w.run(4 * 60 * 60_000);
    expect(w.delivered).toEqual(['a']);
  });
});

test('a sandbox row is not a place while it waits, sleeps, or is gone', async () => {
  await connect(1);
  const w = world({}, { agentsFinish: false });
  for (const [i, state] of ['stopped', 'lost', 'failed', 'queued'].entries()) {
    expectOk(
      await sqlThreadSandboxStore.put(
        buildThreadSandboxRow({ threadId: `old-${i}`, userId: OWNER, connectionId: CONN, state }),
      ),
    );
  }
  await w.ask('a');
  await w.run(10_000);
  expect(w.delivered).toEqual(['a']);

  // A failed one whose machine was not freed yet still takes the provider's place.
  expectOk(await sqlThreadSandboxStore.put(buildThreadSandboxRow({ threadId: 'a' })));
  expectOk(
    await sqlThreadSandboxStore.put(
      buildThreadSandboxRow({
        threadId: 'broken',
        userId: OWNER,
        connectionId: 'conn-3',
        sandboxId: 'fake-9',
        state: 'failed',
      }),
    ),
  );
  await connect(1, 'conn-3');
  await w.ask('c', {}, {}, 'conn-3');
  expect(expectOk(await sandboxQueueStore.claimNext('conn-3', w.time.now())).kind).toBe('full');
});
