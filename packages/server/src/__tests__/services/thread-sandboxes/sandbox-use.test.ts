/**
 * Work that has no agent turn (a factory step, a proof) on a thread's sandbox:
 * it counts as use, and wakes a machine that sleeps (openspec
 * factory-sandbox-capacity, D5).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { expectOk } from '@funny/sandbox/testing';
import { err, ok, type Result } from 'neverthrow';

import { setConnection } from '../../../db/index.js';
import {
  setSandboxGate,
  sandboxGate,
} from '../../../services/thread-sandboxes/sandbox-gate-instance.js';
import type { SandboxGate } from '../../../services/thread-sandboxes/sandbox-gate.js';
import {
  sandboxInLine,
  sandboxQueueStore,
} from '../../../services/thread-sandboxes/sandbox-queue.js';
import { listReclaimable } from '../../../services/thread-sandboxes/sandbox-reclaimer.js';
import {
  noteSandboxUse,
  wakeSandboxForWork,
} from '../../../services/thread-sandboxes/sandbox-use.js';
import type { ProvisionError } from '../../../services/thread-sandboxes/thread-sandbox-service.js';
import { sqlThreadSandboxStore } from '../../../services/thread-sandboxes/thread-sandbox-store.js';
import { buildThreadSandboxRow } from '../../helpers/builders-services.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let before: SandboxGate | null;

beforeEach(() => {
  testDb = createTestDb();
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  before = sandboxGate();
});

afterEach(() => {
  setSandboxGate(before);
  testDb.sqlite.close();
});

async function sandbox(threadId: string, state: string) {
  seedThread(testDb.db, {
    id: threadId,
    projectId: 'p1',
    userId: 'alice',
    status: 'completed',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  expectOk(
    await sqlThreadSandboxStore.put(buildThreadSandboxRow({ threadId, userId: 'alice', state })),
  );
}

/** A gate that answers a wake with `answer`; `onPoke` is the line moving. */
function gate(
  answer: () => Promise<Result<string, ProvisionError>>,
  onPoke: () => Promise<void> = async () => {},
) {
  const unused = () => {
    throw new Error('not part of this test');
  };
  setSandboxGate({
    wake: answer,
    poke: () => void onPoke(),
    machineFreed: unused,
    pass: unused,
    leaveMessage: unused,
    stop: unused,
    settled: unused,
  });
}
const noRoom = async () => err({ kind: 'waiting' as const, message: 'full' });

test('a machine a step uses is not idle', async () => {
  await sandbox('used', 'running');
  await sandbox('idle', 'running');
  await noteSandboxUse('used');
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const idle = expectOk(await listReclaimable('conn-1', minuteAgo));
  expect(idle.map((row) => row.threadId)).toEqual(['idle']);
});

test('a running sandbox needs no wake, and a dead or foreign one gets none', async () => {
  gate(async () => {
    throw new Error('nothing to wake');
  });
  await sandbox('up', 'running');
  await sandbox('dead', 'lost');
  expect(await wakeSandboxForWork('up', 'alice')).toBe(true);
  expect(await wakeSandboxForWork('up', 'mallory')).toBe(false);
  expect(await wakeSandboxForWork('dead', 'alice')).toBe(false);
  expect(await wakeSandboxForWork('missing', 'alice')).toBe(false);
});

test('a sleeping one is woken now when a machine is free', async () => {
  await sandbox('a', 'stopped');
  gate(async () => ok('runner-a'));
  expect(await wakeSandboxForWork('a', 'alice')).toBe(true);
  expect(await sandboxInLine('a')).toBe(false);
});

test('without room the step stands in line until its machine is up', async () => {
  await sandbox('a', 'stopped');
  gate(noRoom, async () => {
    await sqlThreadSandboxStore.transition('a', 'RESUME');
    await sqlThreadSandboxStore.transition('a', 'READY');
    expectOk(await sandboxQueueStore.take('a'));
  });
  expect(await wakeSandboxForWork('a', 'alice', 1)).toBe(true);
});

test('a wake that fails in line ends the wait', async () => {
  await sandbox('a', 'stopped');
  gate(noRoom, async () => void expectOk(await sandboxQueueStore.take('a')));
  expect(await wakeSandboxForWork('a', 'alice', 1)).toBe(false);
});
