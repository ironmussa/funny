/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The role runner's runner adapter (openspec factory-role-runner, D2): read-
 * only role threads on the enabler's runner, built from the waits, follow-ups,
 * cleanups and launches the engine owns. One builder per place a role runs.
 */

import { eq } from 'drizzle-orm';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import type { RoleThreads } from '../role-runner/index.js';
import { finishRoleThreadStage } from '../runs/index.js';
import { findLaunchedThread } from './factory-flow-runs-support.js';
import { cleanupFactoryWorktrees } from './factory-thread-requests.js';
import {
  createThreadWaits,
  lastThreadMessage,
  ROLE_QUIET_ANSWER_MS,
} from './factory-thread-waits.js';
import { launchFor, type FactoryWatcherDeps } from './factory-watcher-state.js';

/** A thread's stored status, or null when it is gone. */
async function storedThreadStatus(threadId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: threads.status })
    .from(threads)
    .where(eq(threads.id, threadId));
  return row?.status ?? null;
}

/**
 * The sentinel's threads: started as the enabler of the factory that saw the
 * red branch, read by their stored status on a later tick, and retired once
 * their answer is read (out of the board's Review column, the checkout removed
 * when nothing in it would be lost).
 */
export function sentinelRoleThreads(
  d: FactoryWatcherDeps,
  owner: { userId: string; projectId: string },
): RoleThreads {
  return {
    launch: (body) => launchFor(d)({ userId: owner.userId, body }),
    find: (prefix, since) => findLaunchedThread(owner, prefix, since, true),
    wait: d.waitThread ?? createThreadWaits({ quietAnswerMs: ROLE_QUIET_ANSWER_MS }),
    status: storedThreadStatus,
    finalMessage: d.lastThreadMessage ?? lastThreadMessage,
    release: async (threadId) => {
      await finishRoleThreadStage(threadId, 'factory sentinel answered');
      // Read-only, but its checkout goes only when nothing in it would be lost.
      await cleanupFactoryWorktrees(d.ports, owner.userId, [threadId], d.browserEvents, {
        keepUnsaved: true,
      });
    },
  };
}
