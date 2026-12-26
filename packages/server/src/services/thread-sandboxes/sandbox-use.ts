/**
 * Keeps a sandbox that works without its agent awake (openspec
 * factory-sandbox-capacity, D5): a factory step or a proof runs on the machine
 * of a thread whose agent finished. Each request about it counts as use, noted
 * on the row, so no server takes the machine for idle.
 */

import type { Result } from 'neverthrow';

import { requestRunner, RUNNER_UNAVAILABLE_PREFIX, type RunnerReply } from '../runner-request.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { sandboxGate } from './sandbox-gate-instance.js';
import { WAKE_TIMEOUT_MS } from './sandbox-gate.js';
import { sandboxInLine, sandboxQueueStore } from './sandbox-queue.js';
import { sqlThreadSandboxStore, type ThreadSandboxRow } from './thread-sandbox-store.js';

/** A step is polled every few seconds; the row needs less. */
const NOTE_EVERY_MS = 15_000;
const notedAt = new Map<string, number>();

/** The thread's sandbox is in use now. Does nothing for a thread without a running one. */
export async function noteSandboxUse(threadId: string): Promise<void> {
  const now = Date.now();
  if (now - (notedAt.get(threadId) ?? 0) < NOTE_EVERY_MS) return;
  for (const [id, at] of notedAt) if (now - at >= NOTE_EVERY_MS) notedAt.delete(id);
  notedAt.set(threadId, now);
  await sqlThreadSandboxStore.noteUse(threadId);
}

const WAIT_POLL_MS = 3_000;
/** As long as a factory step may wait for its agent. */
const MAX_WAIT_MS = 24 * 60 * 60_000;

/** Wake the stopped sandbox now, or put it in line. Yields which, or `failed`. */
async function wakeOrQueue(row: ThreadSandboxRow): Promise<'up' | 'in-line' | 'failed'> {
  const { threadId, connectionId, userId } = row;
  const gate = sandboxGate();
  if (!gate) return 'failed';
  const signal = AbortSignal.timeout(WAKE_TIMEOUT_MS);
  const woken = await gate.wake(threadId, { fromPerson: false, signal });
  if (woken.isOk()) return 'up';
  if (woken.error.kind !== 'waiting') return 'failed';
  const queued = await sandboxQueueStore.enqueue({
    threadId,
    connectionId,
    userId,
    kind: 'wake',
    payload: {},
  });
  if (queued.isErr()) return 'failed';
  gate.poke(connectionId);
  return 'in-line';
}

/** A sandbox that left the line asleep: its wake failed. */
const stillQueued = async (threadId: string) =>
  (await sandboxInLine(threadId)) ? ('in-line' as const) : ('failed' as const);

/** The owner's sandbox while it can still come up for work; null otherwise. */
async function usableSandbox(threadId: string, ownerId: string): Promise<ThreadSandboxRow | null> {
  const row = await sqlThreadSandboxStore.get(threadId);
  if (row.isErr() || row.value?.userId !== ownerId) return null;
  return row.value.state === 'failed' || row.value.state === 'lost' ? null : row.value;
}

/**
 * Bring the owner's stopped sandbox up for work that has no message (a factory
 * step), standing in line when no machine is free. Yields whether it runs.
 */
export async function wakeSandboxForWork(
  threadId: string,
  ownerId: string,
  pollMs = WAIT_POLL_MS,
): Promise<boolean> {
  const deadline = Date.now() + MAX_WAIT_MS;
  let queued = false;
  while (Date.now() < deadline) {
    const row = await usableSandbox(threadId, ownerId);
    if (!row || row.state === 'running') return row !== null;
    if (row.state === 'stopped') {
      const outcome = await (queued ? stillQueued(threadId) : wakeOrQueue(row));
      if (outcome !== 'in-line') return outcome === 'up';
      queued = true;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return false;
}

const SANDBOX_ASLEEP = `${RUNNER_UNAVAILABLE_PREFIX}thread-sandbox-unavailable`;

/**
 * `requestRunner` for work on a thread's machine: a sandbox that sleeps is woken first
 * (waiting for a free machine if it must), and one that works counts as used.
 */
export async function requestThreadRunner<Body>(
  ports: RunnerPorts,
  { userId, threadId }: { userId: string; threadId: string },
  method: 'GET' | 'POST',
  path: string,
  body: Body | null,
): Promise<Result<RunnerReply, string>> {
  await noteSandboxUse(threadId);
  const sent = await requestRunner(ports, userId, method, path, body);
  const asleep = sent.isErr() && sent.error === SANDBOX_ASLEEP;
  if (method !== 'POST' || !asleep) return sent;
  return (await wakeSandboxForWork(threadId, userId))
    ? requestRunner(ports, userId, method, path, body)
    : sent;
}
