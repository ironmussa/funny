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
import { err } from 'neverthrow';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import {
  createThreadWaits,
  lastThreadMessage,
  ROLE_QUIET_ANSWER_MS,
} from '../../thread-waits/thread-waits.js';
import type { RoleThreads } from '../role-runner/index.js';
import { finishRoleThreadStage } from '../runs/index.js';
import { findLaunchedThread, threadCompletedAt } from './factory-flow-runs-support.js';
import {
  cleanupFactoryWorktrees,
  sendFactoryFollowUp,
  stopFactoryThreads,
} from './factory-thread-requests.js';
import { launchFor, type FactoryWatcherDeps } from './factory-watcher-state.js';

/** A thread's stored status, or null when it is gone. */
export async function storedThreadStatus(threadId: string): Promise<string | null> {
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
  return watcherRoleThreads(d, owner, 'factory sentinel answered');
}

/** The scoring threads of live runs (openspec factory-outcomes-over-time, D7): like the sentinel's. */
export function scorerRoleThreads(
  d: FactoryWatcherDeps,
  owner: { userId: string; projectId: string },
): RoleThreads {
  return watcherRoleThreads(d, owner, 'factory scorer answered');
}

/**
 * The pull request comment triage's threads (openspec factory-pr-comments):
 * started and read on the watcher's ticks like the sentinel's, and stopped
 * when it does not answer in time.
 */
export function prCommentRoleThreads(
  d: FactoryWatcherDeps,
  owner: { userId: string; projectId: string },
): RoleThreads {
  return {
    ...watcherRoleThreads(d, owner, 'factory comment triage answered'),
    abandon: async (threadId) => {
      await stopFactoryThreads(d.ports, owner.userId, [threadId]);
    },
  };
}

/** Role threads started on one tick and read on a later one, as the enabler. */
function watcherRoleThreads(
  d: FactoryWatcherDeps,
  owner: { userId: string; projectId: string },
  answered: string,
): RoleThreads {
  return {
    launch: (body) => launchFor(d)({ userId: owner.userId, body }),
    find: (prefix, since) => findLaunchedThread(owner, prefix, since, true),
    wait: d.waitThread ?? createThreadWaits({ quietAnswerMs: ROLE_QUIET_ANSWER_MS }),
    status: storedThreadStatus,
    finalMessage: d.lastThreadMessage ?? lastThreadMessage,
    release: async (threadId) => {
      await finishRoleThreadStage(threadId, answered);
      // Read-only, but its checkout goes only when nothing in it would be lost.
      await cleanupFactoryWorktrees(d.ports, owner.userId, [threadId], d.browserEvents, {
        keepUnsaved: true,
      });
    },
  };
}

/**
 * The spec writer's threads, as `owner` (the enabler, in the run's project):
 * adopted by title, launched, asked again or for a revision with a follow-up,
 * and freed when the run leaves `needs_spec` (only an unchanged worktree is
 * removed). Without an owner, a thread can only be read.
 */
export function specRoleThreads(
  d: FactoryWatcherDeps,
  owner: { userId: string; projectId: string } | null,
  wait: RoleThreads['wait'],
): RoleThreads {
  const read = { wait, finalMessage: d.lastThreadMessage ?? lastThreadMessage };
  if (!owner) {
    return {
      ...read,
      launch: async () => err({ message: 'the spec writer cannot start now' }),
      find: async () => null,
    };
  }
  const { userId } = owner;
  return {
    ...read,
    launch: (body) => launchFor(d)({ userId, body }),
    find: (prefix, since) => findLaunchedThread(owner, prefix, since, true),
    followUp: {
      send: (threadId, content) =>
        d.followUp
          ? d.followUp(userId, threadId, content)
          : sendFactoryFollowUp(d.ports, userId, threadId, content),
      completedAt: threadCompletedAt,
    },
    release: async (threadId) => {
      await cleanupFactoryWorktrees(d.ports, userId, [threadId], d.browserEvents, {
        keepUnsaved: true,
        // A read-only role whose answer is stored: the same cleanup as a finished review.
        reason: 'review-finished',
      });
    },
  };
}
