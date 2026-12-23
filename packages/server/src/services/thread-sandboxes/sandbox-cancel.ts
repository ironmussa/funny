/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Stop a thread that waits for its sandbox (openspec factory-sandbox-capacity).
 * Its agent does not run and its runner is not there to ask, so the server ends
 * the wait: the thread leaves the line and starts nothing later.
 */

import { repos } from '../../db/repos.js';
import type { BrowserEvent } from '../runner-ports.js';
import { cancelProvision } from './provision-registry.js';
import { sandboxQueueStore } from './sandbox-queue.js';
import { sqlThreadSandboxStore } from './thread-sandbox-store.js';

const STOPPED = 'Stopped before its sandbox was ready.';

/** Take the thread out of the line. Yields false when it was in none. */
export async function cancelWaitingSandbox(
  threadId: string,
  browserEvents?: { toUser(userId: string, event: BrowserEvent): void },
): Promise<boolean> {
  const taken = await sandboxQueueStore.take(threadId);
  if (taken.isErr()) throw new Error(taken.error);
  const entry = taken.value;
  if (!entry) return false;
  if (entry.kind === 'create') {
    // Interrupted, a setup destroys what it made and fails its row itself.
    if (!cancelProvision(threadId)) {
      await sqlThreadSandboxStore.transition(threadId, 'FAIL', { error: STOPPED });
    }
  }
  // A thread whose agent never ran is `failed`, so its next message tries again.
  const status = entry.kind === 'create' ? 'failed' : 'stopped';
  await repos.threads().updateThread(threadId, { status, completedAt: new Date().toISOString() });
  browserEvents?.toUser(entry.userId, {
    type: 'thread:updated',
    threadId,
    data: status === 'failed' ? { status, error: STOPPED } : { status },
  });
  return true;
}
