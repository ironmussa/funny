/**
 * @domain subdomain: Thread Management
 * @domain type: app-service
 * @domain layer: application
 *
 * The worktree of a backlog thread. It is not made when the thread is created
 * but when it first starts: moved to in progress on the board (`update.ts`) or
 * given its first message (`messaging.ts`). Both start it through here.
 */

import type { ThreadStatus } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { hasNoWorktreeRecorded } from '../thread-context.js';
import * as tm from '../thread-manager.js';
import { wsBroker } from '../ws-broker.js';
import { emitAgentFailed, emitThreadUpdated } from './helpers.js';
import { copyThreadUploads } from './staged-uploads.js';
import { recordPreparedWorktree, worktreeStepLog } from './worktree-created-event.js';
import { prepareWorktree } from './worktree-preparation.js';

type StoredThread = NonNullable<Awaited<ReturnType<typeof tm.getThread>>>;

/** A worktree still to be made: whose it is, its branch and the project checkout. */
interface FirstWorktree {
  thread: StoredThread;
  branch: string;
  projectPath: string;
}

/** The branch of a backlog thread whose worktree is not made yet; null for any other thread. */
export function firstWorktreeBranch(thread: StoredThread): string | null {
  if (thread.status !== 'idle' || !hasNoWorktreeRecorded(thread)) return null;
  return thread.branch || null;
}

/**
 * Copy the uploads adopted into the project checkout to the thread's own one.
 * Never fails the start: the agent is only left without those files.
 */
export async function copyUploadsToCheckout(
  threadId: string,
  projectPath: string,
  cwd: string,
): Promise<void> {
  if (cwd === projectPath) return;
  const copied = await copyThreadUploads(projectPath, cwd, threadId);
  if (copied.isErr()) {
    log.warn('Failed to copy uploads into worktree', {
      namespace: 'agent',
      threadId,
      error: copied.error.message,
    });
  }
}

/** Make the worktree and record it on the thread; null when it could not be made (recorded too). */
async function makeFirstWorktree(
  { thread, branch, projectPath }: FirstWorktree,
  readyStatus: ThreadStatus,
): Promise<string | null> {
  const { id: threadId, userId } = thread;
  const baseBranch = thread.baseBranch || undefined;
  const steps = worktreeStepLog();
  const prepared = await prepareWorktree({
    projectPath,
    branchName: branch,
    baseBranch,
    userId,
    threadId,
    flow: 'idle-start',
    projectId: thread.projectId,
    observe: steps.observe,
  });
  await recordPreparedWorktree(
    userId,
    threadId,
    { branch, baseBranch, steps: steps.list() },
    prepared,
  );
  if (prepared.isErr()) {
    await tm.updateThread(threadId, { status: 'failed' });
    emitThreadUpdated(userId, threadId, { status: 'failed' });
    return null;
  }

  const worktreePath = prepared.value;
  await tm.updateThread(threadId, { worktreePath, status: readyStatus });
  wsBroker.emitToUser(userId, {
    type: 'worktree:setup_complete',
    threadId,
    data: { branch, worktreePath },
  });
  emitThreadUpdated(userId, threadId, { status: readyStatus, branch, worktreePath });
  return worktreePath;
}

/**
 * Move the thread to `setting_up`, then make its worktree and run `start` in it
 * in the background (setup commands can take minutes). The thread fails when
 * either does. `readyStatus` is where the thread waits for `start`.
 */
export async function startInFirstWorktree(
  worktree: FirstWorktree,
  start: (worktreePath: string) => Promise<Result<unknown, DomainError>>,
  readyStatus: ThreadStatus = 'pending',
): Promise<void> {
  const { id: threadId, userId } = worktree.thread;
  await tm.updateThread(threadId, { status: 'setting_up' });
  emitThreadUpdated(userId, threadId, { status: 'setting_up', stage: 'in_progress' });

  void (async () => {
    try {
      const worktreePath = await makeFirstWorktree(worktree, readyStatus);
      if (!worktreePath) return;
      await copyUploadsToCheckout(threadId, worktree.projectPath, worktreePath);
      const started = await start(worktreePath);
      if (started.isErr()) throw new Error(started.error.message);
    } catch (error) {
      log.error('Failed to setup worktree and start agent', {
        namespace: 'agent',
        threadId,
        error,
      });
      await tm.updateThread(threadId, {
        status: 'failed',
        completedAt: new Date().toISOString(),
      });
      emitAgentFailed(userId, threadId);
    }
  })();
}
