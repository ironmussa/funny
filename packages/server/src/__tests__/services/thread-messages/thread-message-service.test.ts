/**
 * Accepting a thread-to-thread message (openspec thread-to-thread-messages):
 * who may send to whom, the limits, and held versus direct.
 */
import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_THREAD_MESSAGE_LIMITS,
  type ThreadMessageLimits,
} from '@funny/shared/contracts/thread-messages';
import { eq } from 'drizzle-orm';

import { threadMessages, threads, threadShares } from '../../../db/schema.js';
import {
  createThreadMessageService,
  threadIdOfTarget,
  type SendThreadMessageInput,
} from '../../../services/thread-messages/thread-message-service.js';
import { createThreadMessageStore } from '../../../services/thread-messages/thread-message-store.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');

function setup(
  opts: {
    runs?: boolean;
    sandboxBound?: string | null;
    reachesReceiver?: boolean;
    limits?: Partial<ThreadMessageLimits>;
  } = {},
) {
  const { db } = createTestDb();
  seedProject(db, { id: 'p1', userId: 'owner' });
  seedThread(db, { id: 'a', projectId: 'p1', userId: 'owner', title: 'Sender' });
  seedThread(db, { id: 'b', projectId: 'p1', userId: 'owner', title: 'Receiver' });
  let clock = NOW;
  let n = 0;
  const store = createThreadMessageStore(db, {
    newId: () => `m${++n}`,
    now: () => new Date(clock),
  });
  const service = createThreadMessageService({
    db,
    store,
    canRunnerActOnThread: async (_runner, owner, thread) =>
      (opts.runs ?? true) &&
      owner === 'owner' &&
      (thread === 'a' || (opts.reachesReceiver ?? true)),
    sandboxThreadOfRunner: async () => opts.sandboxBound ?? null,
    // The limits are the owner's, never those of a runner or a thread id.
    limitsOf: async (ownerId) =>
      ownerId === 'owner'
        ? { ...DEFAULT_THREAD_MESSAGE_LIMITS, ...opts.limits }
        : DEFAULT_THREAD_MESSAGE_LIMITS,
    now: () => new Date(clock),
  });
  const stored = () => db.select().from(threadMessages).all();
  return { db, service, stored, advance: (ms: number) => (clock += ms) };
}

const input = (over: Partial<SendThreadMessageInput> = {}): SendThreadMessageInput => ({
  runnerId: 'r1',
  runnerOwnerId: 'owner',
  fromThreadId: 'a',
  target: 'b',
  content: 'please fix the fallow findings in your commit',
  chainDepth: 1,
  ...over,
});

async function refusal(service: ReturnType<typeof setup>['service'], over = {}) {
  const result = await service.send(input(over));
  expect(result.isErr()).toBe(true);
  return result._unsafeUnwrapErr();
}

describe('threadIdOfTarget', () => {
  test('reads a bare id and a funny link', () => {
    expect(threadIdOfTarget('abc_12-3')).toBe('abc_12-3');
    expect(threadIdOfTarget('https://funny.app/projects/p1/threads/xyz?left=kanban')).toBe('xyz');
    expect(threadIdOfTarget('http://localhost:5173/scratch/s1#end')).toBe('s1');
    expect(threadIdOfTarget('  ')).toBeNull();
    expect(threadIdOfTarget('not a thread')).toBeNull();
  });
});

describe('thread message service', () => {
  test('a message to another thread of the owner is held by default', async () => {
    const { service, stored } = setup();
    const sent = (
      await service.send(input({ target: 'https://x/projects/p1/threads/b' }))
    )._unsafeUnwrap();
    expect(sent).toMatchObject({
      state: 'held',
      fromThreadId: 'a',
      toThreadId: 'b',
      ownerId: 'owner',
    });
    expect(stored()).toHaveLength(1);
  });

  test('a receiver that takes messages directly gets it delivering', async () => {
    const { db, service } = setup();
    db.update(threads).set({ acceptsThreadMessages: 1 }).run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('delivering');
  });

  test('a sandbox sender is always held', async () => {
    const { db, service } = setup({ sandboxBound: 'a' });
    db.update(threads).set({ acceptsThreadMessages: 1 }).run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('held');
  });

  test('a spawned child and its parent talk directly, both ways', async () => {
    const { db, service } = setup();
    // b was started by a with funny_spawn_thread.
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'a' })
      .where(eq(threads.id, 'b'))
      .run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('delivering');
  });

  test('a spawned child writes to its parent directly', async () => {
    const { db, service } = setup();
    // a (the sender) was started by b.
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'b' })
      .where(eq(threads.id, 'a'))
      .run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('delivering');
  });

  // openspec thread-message-steer
  test.each(['steer', 'interrupt'])('%s is only for a spawned pair', async (mode) => {
    const { db, service, stored } = setup();
    // The owner lets b take messages directly: into its queue, not into its turn.
    db.update(threads).set({ acceptsThreadMessages: 1 }).run();
    const refused = await refusal(service, { mode });
    expect(refused.kind).toBe('refused');
    expect(refused.message).toContain('funny_spawn_thread');
    expect(stored()).toHaveLength(0);

    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'a' })
      .where(eq(threads.id, 'b'))
      .run();
    expect((await service.send(input({ mode })))._unsafeUnwrap().state).toBe('delivering');
  });

  test('a spawned child may redirect its parent', async () => {
    const { db, service } = setup();
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'b' })
      .where(eq(threads.id, 'a'))
      .run();
    expect((await service.send(input({ mode: 'steer' })))._unsafeUnwrap().state).toBe('delivering');
  });

  test('an unknown mode is refused, and an absent or empty one is queue', async () => {
    const { service, stored } = setup();
    expect((await refusal(service, { mode: 'urgent' })).message).toContain(
      'queue, steer, interrupt',
    );
    expect(stored()).toHaveLength(0);
    expect((await service.send(input({ mode: '' }))).isOk()).toBe(true);
    expect((await service.send(input({ mode: 'queue' }))).isOk()).toBe(true);
  });

  // openspec spawn-thread-on-another-runner: the owner approved one prompt on
  // the other machine, not every message its parent sends there later.
  test('a parent’s message to a child on a runner it does not reach is held', async () => {
    const { db, service } = setup({ reachesReceiver: false });
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'a' })
      .where(eq(threads.id, 'b'))
      .run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('held');
  });

  test('a child on another runner answers its parent directly', async () => {
    const { db, service } = setup({ reachesReceiver: false });
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'b' })
      .where(eq(threads.id, 'a'))
      .run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('delivering');
  });

  test('a fork or a pipeline child is not a spawn pair: held', async () => {
    const { db, service } = setup();
    db.update(threads).set({ source: 'web', parentThreadId: 'a' }).where(eq(threads.id, 'b')).run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('held');
  });

  test('two children of the same parent are not a spawn pair: held', async () => {
    const { db, service } = setup();
    seedThread(db, { id: 'parent', projectId: 'p1', userId: 'owner' });
    for (const id of ['a', 'b']) {
      db.update(threads)
        .set({ source: 'agent-spawn', parentThreadId: 'parent' })
        .where(eq(threads.id, id))
        .run();
    }
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('held');
  });

  test('a sandbox sender is held even to its spawn parent', async () => {
    const { db, service } = setup({ sandboxBound: 'a' });
    db.update(threads)
      .set({ source: 'agent-spawn', parentThreadId: 'b' })
      .where(eq(threads.id, 'a'))
      .run();
    expect((await service.send(input()))._unsafeUnwrap().state).toBe('held');
  });

  test("another user's thread is not found, and nothing is stored", async () => {
    const { db, service, stored } = setup();
    seedThread(db, { id: 'c', projectId: 'p1', userId: 'someone-else' });
    expect((await refusal(service, { target: 'c' })).kind).toBe('not-found');
    expect((await refusal(service, { target: 'missing' })).kind).toBe('not-found');
    expect(stored()).toHaveLength(0);
  });

  test('a thread shared with the owner at steer is not found', async () => {
    const { db, service } = setup();
    seedThread(db, { id: 'shared', projectId: 'p1', userId: 'someone-else' });
    db.insert(threadShares)
      .values({
        threadId: 'shared',
        sharedWithUserId: 'owner',
        sharedByUserId: 'someone-else',
        level: 'steer',
        createdAt: new Date(NOW).toISOString(),
      })
      .run();
    expect((await refusal(service, { target: 'shared' })).kind).toBe('not-found');
  });

  test('refuses itself, archived, read-only and external sessions', async () => {
    const { db, service, stored } = setup();
    seedThread(db, { id: 'arch', projectId: 'p1', userId: 'owner', archived: 1 });
    seedThread(db, { id: 'ro', projectId: 'p1', userId: 'owner', readOnly: 1 });
    seedThread(db, { id: 'ext', projectId: 'p1', userId: 'owner', createdBy: 'external' });
    // An ingested session names its provider, whoever created its row.
    seedThread(db, { id: 'ext2', projectId: 'p1', userId: 'owner', provider: 'external' });
    expect((await refusal(service, { target: 'ext2' })).message).toContain('external');
    expect((await refusal(service, { target: 'a' })).message).toContain('itself');
    expect((await refusal(service, { target: 'arch' })).message).toContain('archived');
    expect((await refusal(service, { target: 'ro' })).message).toContain('read-only');
    expect((await refusal(service, { target: 'ext' })).message).toContain('external');
    expect(stored()).toHaveLength(0);
  });

  test('a runner that does not run the sending thread is refused, and nothing is stored', async () => {
    const { service, stored } = setup({ runs: false });
    const error = await refusal(service);
    expect(error.kind).toBe('refused');
    expect(error.message).toContain('does not run');
    expect(stored()).toHaveLength(0);
  });

  test('refuses an empty or too long message', async () => {
    const { service } = setup();
    expect((await refusal(service, { content: '   ' })).message).toContain('empty');
    expect((await refusal(service, { content: 'x'.repeat(20_001) })).message).toContain('20000');
  });

  test('the eleventh message of a chain is refused', async () => {
    const { service, stored } = setup();
    expect((await service.send(input({ chainDepth: 10 }))).isOk()).toBe(true);
    expect((await refusal(service, { chainDepth: 11 })).message).toContain('chain');
    expect(stored()).toHaveLength(1);
  });

  test("the owner's own limits replace the defaults", async () => {
    const limits = { chainDepth: 2, perHour: 3, held: 2, length: 1_000 };
    const { db, service } = setup({ limits });
    seedThread(db, { id: 'c', projectId: 'p1', userId: 'owner' });
    expect((await refusal(service, { chainDepth: 3 })).message).toContain('longer than 2');
    expect((await refusal(service, { content: 'x'.repeat(1_001) })).message).toContain('1000');
    for (let i = 0; i < 2; i++) expect((await service.send(input())).isOk()).toBe(true);
    expect((await refusal(service)).message).toContain('waiting for its owner');
    expect((await service.send(input({ target: 'c' }))).isOk()).toBe(true);
    expect((await refusal(service, { target: 'c' })).message).toContain('in the last hour');
  });

  test('a receiver with 5 held messages takes no more', async () => {
    const { service } = setup();
    for (let i = 0; i < 5; i++) expect((await service.send(input())).isOk()).toBe(true);
    expect((await refusal(service)).message).toContain('waiting for its owner');
  });

  test('parallel sends cannot hold more than 5 messages for one receiver', async () => {
    const { service, stored } = setup();
    const results = await Promise.all(Array.from({ length: 8 }, () => service.send(input())));
    expect(results.filter((r) => r.isOk())).toHaveLength(5);
    expect(stored()).toHaveLength(5);
  });

  test('a sender with 20 messages in the last hour is told when it may send again', async () => {
    const { db, service, advance } = setup();
    for (let i = 0; i < 20; i++) {
      // Spread over receivers so the held cap does not trip first.
      const id = `r${i}`;
      seedThread(db, { id, projectId: 'p1', userId: 'owner' });
      expect((await service.send(input({ target: id }))).isOk()).toBe(true);
      advance(60_000);
    }
    const error = await refusal(service);
    expect(error.message).toContain('2026-11-30T13:00:00.000Z');
    advance(60 * 60_000);
    expect((await service.send(input())).isOk()).toBe(true);
  });
});
