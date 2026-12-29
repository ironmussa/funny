/**
 * Spawn requests (openspec spawn-thread-on-another-runner): nothing starts
 * before the owner approves, an approval starts the stored request once, and
 * the agent hears how it ended. Real migrated in-memory SQLite.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { err, ok, type Result } from 'neverthrow';

import {
  createSpawnRequestsService,
  SPAWN_REQUEST_MAX_PENDING,
  SPAWN_REQUEST_MAX_PER_HOUR,
  SPAWN_REQUEST_START_TIMEOUT_MS,
  SPAWN_REQUEST_TTL_MS,
  type SpawnAsk,
} from '../../services/spawn-requests/service.js';
import { createSpawnRequestStore } from '../../services/spawn-requests/store.js';
import { createTestDb } from '../helpers/test-db.js';

const ask: SpawnAsk = {
  threadId: 't1',
  ownerId: 'alice',
  projectId: 'p-funny',
  title: 'Summary',
  prompt: 'Add a summary',
  mode: 'local',
  model: '',
};

let db: ReturnType<typeof createTestDb>['db'];
let now: Date;
let started: SpawnAsk[];
let followUps: { ownerId: string; threadId: string; content: string }[];
let outcome: () => Promise<Result<string, string>>;

function service() {
  let ids = 0;
  return createSpawnRequestsService({
    db,
    newId: () => `req-${++ids}`,
    now: () => now,
    projectName: async () => 'funny',
    runnerName: async () => 'workstation',
    start: async (order) => {
      started.push(order);
      return outcome();
    },
    postFollowUp: async (ownerId, threadId, content) => {
      followUps.push({ ownerId, threadId, content });
    },
  });
}

const later = (ms: number) => {
  now = new Date(now.getTime() + ms);
};

beforeEach(() => {
  db = createTestDb().db;
  now = new Date('2026-12-29T10:00:00.000Z');
  started = [];
  followUps = [];
  outcome = async () => ok('child-1');
});

describe('asking', () => {
  test('stores the request and starts nothing', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    const view = (await requests.get('alice', 't1', id))._unsafeUnwrap();
    expect(view).toMatchObject({
      state: 'pending',
      prompt: 'Add a summary',
      projectName: 'funny',
      runnerName: 'workstation',
      canAnswer: true,
    });
    expect(started).toEqual([]);
    expect(followUps).toEqual([]);
  });

  test('the same ask again is the same request', async () => {
    const requests = service();
    const first = (await requests.create(ask))._unsafeUnwrap();
    expect((await requests.create(ask))._unsafeUnwrap()).toBe(first);
    expect((await requests.create({ ...ask, prompt: 'Other' }))._unsafeUnwrap()).not.toBe(first);
  });

  test('parallel asks do not pass the waiting limit', async () => {
    const requests = service();
    const asks = Array.from({ length: SPAWN_REQUEST_MAX_PENDING + 2 }, (_, i) =>
      requests.create({ ...ask, prompt: `task ${i}` }),
    );
    const results = await Promise.all(asks);
    expect(results.filter((r) => r.isOk())).toHaveLength(SPAWN_REQUEST_MAX_PENDING);
  });

  test('an owner’s agents ask a limited number per hour, over every thread', async () => {
    const requests = service();
    for (let i = 0; i < SPAWN_REQUEST_MAX_PER_HOUR; i++) {
      expect((await requests.create({ ...ask, threadId: `t${i}` })).isOk()).toBe(true);
    }
    const over = await requests.create({ ...ask, threadId: 'other' });
    expect(over._unsafeUnwrapErr().kind).toBe('limited');
    later(60 * 60 * 1000 + 1);
    expect((await requests.create({ ...ask, threadId: 'other' })).isOk()).toBe(true);
  });
});

describe('answering', () => {
  test('approving starts the stored request once and tells the agent', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    const answers = await Promise.all([
      requests.approve('alice', 't1', id),
      requests.approve('alice', 't1', id),
    ]);
    expect(answers.filter((a) => a.isOk())).toHaveLength(1);
    expect(started).toEqual([ask]);
    const view = (await requests.get('alice', 't1', id))._unsafeUnwrap();
    expect(view).toMatchObject({ state: 'started', startedThreadId: 'child-1', canAnswer: false });
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toMatchObject({ ownerId: 'alice', threadId: 't1' });
    expect(followUps[0]?.content).toContain('child-1');
  });

  test('a start that failed leaves the request open with the reason', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    outcome = async () => err('Project runner offline');
    expect((await requests.approve('alice', 't1', id))._unsafeUnwrapErr()).toEqual({
      kind: 'not-started',
      message: 'Project runner offline',
    });
    expect(followUps).toEqual([]);
    outcome = async () => ok('child-2');
    expect((await requests.approve('alice', 't1', id)).isOk()).toBe(true);
  });

  test('a declined request never starts', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    expect((await requests.decline('alice', 't1', id)).isOk()).toBe(true);
    expect((await requests.approve('alice', 't1', id))._unsafeUnwrapErr().kind).toBe('conflict');
    expect(started).toEqual([]);
    expect(followUps[0]?.content).toContain('declined');
  });

  test('only the owner answers, and only through the asking thread', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    expect((await requests.approve('bob', 't1', id))._unsafeUnwrapErr().kind).toBe('not-found');
    expect((await requests.approve('alice', 't2', id))._unsafeUnwrapErr().kind).toBe('not-found');
    expect((await requests.get('bob', 't1', id))._unsafeUnwrap()).toMatchObject({
      canAnswer: false,
      runnerName: null,
    });
    expect(started).toEqual([]);
  });
});

describe('ending without an answer', () => {
  test('an old request expires, and the agent is told once', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    later(SPAWN_REQUEST_TTL_MS);
    expect((await requests.approve('alice', 't1', id))._unsafeUnwrapErr().kind).toBe('conflict');
    await requests.sweep();
    expect(started).toEqual([]);
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.content).toContain('expired');
  });

  test('requests of a thread put away take no answer', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    await requests.cancelForThread('t1');
    expect((await requests.approve('alice', 't1', id))._unsafeUnwrapErr().kind).toBe('conflict');
    expect(followUps).toEqual([]);
  });

  test('a start the server lost is reported, never repeated', async () => {
    const requests = service();
    const id = (await requests.create(ask))._unsafeUnwrap();
    // Approved by a process that stopped before it knew the outcome.
    await createSpawnRequestStore(db).moveOne(id, 'approve', { answeredAt: now.toISOString() });
    later(SPAWN_REQUEST_START_TIMEOUT_MS);
    await requests.sweep();
    expect((await requests.get('alice', 't1', id))._unsafeUnwrap().state).toBe('failed');
    expect((await requests.approve('alice', 't1', id))._unsafeUnwrapErr().kind).toBe('conflict');
    expect(started).toEqual([]);
    expect(followUps[0]?.content).toContain('may be running');
  });
});
