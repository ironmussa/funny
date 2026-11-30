/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Requests to a factory run's agent threads on their runner (issue-factory
 * phase 4, factory-flow-execution): stop them when a run is stopped, and send
 * a follow-up when a later agent step continues the run's first thread.
 *
 * The threads are the factory enabler's, so each request is signed as the
 * enabler. The runner is the one the thread runs on, resolved from the
 * thread's own route (`withRunnerFor` with a `request` target, the same rule
 * as the proxy): a sandbox thread's own sandbox runner, any other thread its
 * project's runner — certified for the enabler, never another user's runner.
 * A follow-up to a sandbox stopped while idle wakes it first, as the proxy does.
 */

import type { WorkspaceCleanupReason } from '@funny/shared/activities';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, eq, inArray, isNotNull, ne, notInArray, or } from 'drizzle-orm';
import { err, type Result } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import type { BrowserEvent } from '../../runner-ports.js';
import type { RunnerPorts } from '../../runner-thread-launcher.js';
import { sendToThreadRunner, type ThreadRunnerError } from '../../thread-runner-requests.js';
import { sandboxWaker } from '../../thread-sandboxes/sandbox-lifecycle.js';
import {
  clearThreadWorkspace,
  requestThreadWorkspaceCleanup,
} from '../../thread-workspace-cleanup.js';
import {
  cancelRunnerJob,
  pollRunnerJob,
  startRunnerJob,
  type FactoryStepJobBody,
  type RegressionProofJobBody,
} from '../runner-jobs/index.js';
import type { StepAgentBody } from './factory-action-provider.js';

const ACTIVE_STATUSES = ['running', 'waiting', 'pending', 'setting_up'];

/** Where the cleanup announces a changed thread row to its owner's browsers. */
export interface BrowserEventsPort {
  toUser(userId: string, event: BrowserEvent): void;
}

/** POST `path` (a thread route) to the thread's runner, as `userId`. */
async function postToThread(
  ports: RunnerPorts,
  userId: string,
  path: string,
  body: FollowUpMessageBody | null,
): Promise<Result<void, ThreadRunnerError>> {
  return (await sendToThreadRunner(ports, userId, { method: 'POST', path, body })).map(
    () => undefined,
  );
}

/** A runner's JSON error body (`resultToResponse`). */
/** Start a regression proof job on the thread's runner. Returns the proof id. */
export function startRegressionProofOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  body: RegressionProofJobBody,
): Promise<Result<{ proofId: string; state: string }, string>> {
  return startRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/regression-proof`,
    body,
    z.object({ proofId: z.string(), state: z.string() }),
    'proof start response',
  );
}

/** Poll a regression proof job on the thread's runner. */
export function pollRegressionProofOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  proofId: string,
): Promise<Result<{ state: string; result?: unknown }, string>> {
  return pollRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/regression-proof/${proofId}`,
    'proof-not-found',
    'proof poll response',
  );
}

/** Start a factory step (a command, or integrate) on the thread's runner. Returns the step id. */
export function startFactoryStepOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  body: FactoryStepJobBody,
): Promise<Result<{ stepId: string; state: string }, string>> {
  return startRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/factory-steps`,
    body,
    z.object({ stepId: z.string(), state: z.string() }),
    'factory step start response',
  );
}

/** Poll a factory step on the thread's runner. */
export function pollFactoryStepOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  stepId: string,
): Promise<Result<{ state: string; result?: unknown }, string>> {
  return pollRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/factory-steps/${stepId}`,
    'step-not-found',
    'factory step poll response',
  );
}

/** Stop a factory step on the thread's runner (best effort). */
export function cancelFactoryStepOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  stepId: string,
): Promise<void> {
  return cancelRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/factory-steps/${stepId}`,
    'a factory step',
  );
}

/** Stop the running agent threads among `threadIds` (a stopped run). */
export async function stopFactoryThreads(
  ports: RunnerPorts,
  userId: string,
  threadIds: string[],
): Promise<void> {
  if (threadIds.length === 0) return;
  const active = await db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        inArray(threads.id, threadIds),
        eq(threads.userId, userId),
        inArray(threads.status, ACTIVE_STATUSES),
      ),
    );
  for (const thread of active) {
    const stopped = await postToThread(ports, userId, `/api/threads/${thread.id}/stop`, null);
    if (stopped.isErr()) {
      log.warn('Failed to stop a factory thread', {
        namespace: 'factory',
        threadId: thread.id,
        error: stopped.error.message,
      });
    }
  }
}

/** The runner's `POST /api/threads/:id/message` body a factory follow-up sends (`sendMessageSchema`). */
interface FollowUpMessageBody extends Partial<StepAgentBody> {
  content: string;
  expectedBranch?: string;
}

/**
 * Send `content` as a follow-up to the enabler's thread, which runs its agent
 * again. With `expectedBranch` (the run's branch) the runner refuses it when
 * the thread's worktree was switched to another branch, so the step fails
 * with that reason instead of pushing the wrong branch.
 */
export async function sendFactoryFollowUp(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  content: string,
  expectedBranch?: string,
  /**
   * The step's agent options (provider, model, permission mode, effort, tool
   * lists): every step sends its own, so one step's never carry to the next.
   */
  options?: Partial<StepAgentBody>,
): Promise<Result<void, string>> {
  const [thread] = await db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.id, threadId), eq(threads.userId, userId)));
  if (!thread) return err('the thread no longer exists');
  const path = `/api/threads/${threadId}/message`;
  const message: FollowUpMessageBody = { ...options, content };
  if (expectedBranch) message.expectedBranch = expectedBranch;
  const sent = await postToThread(ports, userId, path, message);
  if (sent.isOk() || !sent.error.sandboxAsleep) return sent.mapErr((e) => e.message);
  // The run waited (e.g. on CI) long enough for its sandbox to sleep: wake it once.
  const waker = sandboxWaker();
  if (!waker) return err(sent.error.message);
  const woken = await waker.wake(threadId, userId);
  if (woken.isErr()) return err(`the sandbox could not be woken: ${woken.error.message}`);
  return (await postToThread(ports, userId, path, message)).mapErr((e) => e.message);
}

/**
 * Remove the worktree and local branch of a merged run's threads on the
 * enabler's runner (`requestThreadWorkspaceCleanup`, reason `factory-merged`),
 * as archiving does. The pull request is merged, so the work lives on the
 * default branch now; left alone, every run would keep a worktree and a branch
 * forever.
 *
 * Only idle worktree threads of the enabler on a local runner: a sandbox is
 * torn down with its own lifecycle, and a thread still running (a member
 * following up) keeps its checkout. Best effort: a runner that is offline
 * leaves them in place (recorded as a failed cleanup), and the merge is not
 * affected.
 *
 * Each cleared thread is announced to its owner as `thread:updated`, so an
 * open thread view stops pointing at the removed worktree without a reload.
 *
 * With `keepUnsaved` (a run that ended without a pull request) the runner
 * removes a worktree only when nothing would be lost with it, and the ones it
 * kept are returned. A runner that cannot answer (offline, or from before that
 * route) leaves the worktree in place, never deleting on a guess, and it is
 * returned too (with zero counts): unchecked is not clean. So is a thread
 * still running: its checkout is left alone and, with `keepUnsaved`, returned
 * as kept, since its agent may still commit (#449: a run ended as "no change"
 * while its agent, still running, held 10 unpushed commits).
 */
export async function cleanupFactoryWorktrees(
  ports: RunnerPorts,
  userId: string,
  threadIds: string[],
  browserEvents?: BrowserEventsPort,
  options: { keepUnsaved?: boolean; reason?: WorkspaceCleanupReason } = {},
): Promise<KeptWorktree[]> {
  const kept: KeptWorktree[] = [];
  if (threadIds.length === 0) return kept;
  // A run that merged, or one that ended without a pull request ("no change").
  const reason = options.keepUnsaved ? 'ended-without-pr' : 'merged';
  const rows = await db
    .select({
      id: threads.id,
      projectId: threads.projectId,
      worktreePath: threads.worktreePath,
      branch: threads.branch,
      status: threads.status,
    })
    .from(threads)
    .where(
      and(
        inArray(threads.id, [...new Set(threadIds)]),
        eq(threads.userId, userId),
        eq(threads.mode, 'worktree'),
        ne(threads.runtime, 'sandbox'),
        isNotNull(threads.worktreePath),
      ),
    );
  for (const thread of rows) {
    if (!thread.projectId || !thread.worktreePath) continue;
    const { id, projectId, worktreePath, branch, status } = thread;
    const left = await cleanupFactoryWorktree(
      ports,
      userId,
      { id, projectId, worktreePath, branch, status },
      { ...options, logReason: reason },
      browserEvents,
    );
    if (left) kept.push(left);
  }
  return kept;
}

/** A worktree left in place whose state was not read: unchecked is not clean. */
const keptUnchecked = (thread: { id: string; worktreePath: string }): KeptWorktree => ({
  threadId: thread.id,
  worktreePath: thread.worktreePath,
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
});

/** One thread of `cleanupFactoryWorktrees`: the worktree it left in place, or null. */
async function cleanupFactoryWorktree(
  ports: RunnerPorts,
  userId: string,
  thread: {
    id: string;
    projectId: string;
    worktreePath: string;
    branch: string | null;
    status: string;
  },
  options: { keepUnsaved?: boolean; reason?: WorkspaceCleanupReason; logReason: string },
  browserEvents?: BrowserEventsPort,
): Promise<KeptWorktree | null> {
  if (ACTIVE_STATUSES.includes(thread.status)) {
    return options.keepUnsaved ? keptUnchecked(thread) : null;
  }
  const workspace = {
    id: thread.id,
    projectId: thread.projectId,
    worktreePath: thread.worktreePath,
    branch: thread.branch,
  };
  const removed = options.keepUnsaved
    ? await removeUnchangedWorktree(ports, userId, workspace, { reason: options.reason })
    : (
        await requestThreadWorkspaceCleanup(ports, {
          userId,
          thread: workspace,
          deleteBranch: !!thread.branch,
          reason: 'factory-merged',
          origin: 'system',
        })
      ).map(() => null);
  if (removed.isErr()) {
    log.warn('Failed to remove a factory run worktree', {
      namespace: 'factory',
      threadId: thread.id,
      reason: options.logReason,
      error: removed.error,
    });
    // Not checked is not clean: the caller must not take the run for "nothing left behind".
    return options.keepUnsaved ? keptUnchecked(thread) : null;
  }
  if (removed.value) {
    log.info('Kept a factory run worktree with unsaved work', {
      namespace: 'factory',
      threadId: thread.id,
      ...removed.value,
    });
    return { threadId: thread.id, worktreePath: thread.worktreePath, ...removed.value };
  }
  await clearThreadWorkspace(thread.id);
  browserEvents?.toUser(userId, {
    type: 'thread:updated',
    threadId: thread.id,
    data: { worktreePath: null, branch: null },
  });
  log.info('Removed a factory run worktree', {
    namespace: 'factory',
    threadId: thread.id,
    reason: options.logReason,
    branch: thread.branch,
  });
  return null;
}

/**
 * Before a retry relaunches a run: remove the worktrees that still hold the
 * run's branch, or that the threads the retry replaces work in, so the new
 * agent thread checks the run's branch out itself. Git checks a branch out in
 * one worktree at a time; left in place, the old worktree made the runner put
 * the new thread on a branch named from its title, and every later step was
 * refused (409, "the thread's worktree is on branch …") until a person removed
 * it by hand.
 *
 * `keep`: the thread the retry continues (its worktree stays). The run's
 * branch is never deleted, since the new thread goes on from its commits;
 * another branch a replaced thread was put on is. A worktree is removed only
 * when nothing would be lost (`remove-unchanged`); the ones kept with unsaved
 * work, or on a runner that did not answer, are returned so the retry can say
 * so instead of starting a run that would stall the same way.
 *
 * `discardUnsaved`: the member confirmed losing what those worktrees hold, so
 * each is removed even with uncommitted changes. No branch is deleted then: a
 * commit, pushed or not, stays on its branch; only uncommitted files are lost.
 */
export async function freeRunBranchForRetry(
  ports: RunnerPorts,
  run: { runBranch: string; threadIds: string[] },
  keep: string[],
  browserEvents?: BrowserEventsPort,
  options: { discardUnsaved?: boolean } = {},
): Promise<KeptWorktree[]> {
  const kept: KeptWorktree[] = [];
  for (const thread of await worktreesHoldingRun(run, keep)) {
    const left = await freeRunWorktree(
      ports,
      thread,
      run.runBranch,
      browserEvents,
      options.discardUnsaved ?? false,
    );
    if (left) kept.push(left);
  }
  return kept;
}

/**
 * Before a lane's sync or finish starts its agent: remove the idle worktrees
 * of the owner's earlier threads that still hold `branch` in the project, with
 * the local branch, so the new thread creates it from the remote copy (which
 * holds what the factory put there). Left in place, the old worktree made the
 * runner refuse the new thread (409) until a person removed it by hand.
 *
 * Nothing is lost: a worktree with uncommitted files is kept and returned, so
 * the caller can say which worktree to look at instead of starting. One whose
 * commits no remote has (the factory rebuilt the remote branch since) loses
 * its folder only: the local branch keeps those commits, and the new thread
 * goes on from it.
 */
export async function freeLaneBranch(
  ports: RunnerPorts,
  lane: { userId: string; projectId: string; branch: string },
  browserEvents?: BrowserEventsPort,
): Promise<KeptWorktree[]> {
  const holders = await db
    .select({
      id: threads.id,
      userId: threads.userId,
      projectId: threads.projectId,
      worktreePath: threads.worktreePath,
      branch: threads.branch,
    })
    .from(threads)
    .where(
      and(
        eq(threads.branch, lane.branch),
        eq(threads.projectId, lane.projectId),
        eq(threads.userId, lane.userId),
        eq(threads.mode, 'worktree'),
        ne(threads.runtime, 'sandbox'),
        isNotNull(threads.worktreePath),
        notInArray(threads.status, ACTIVE_STATUSES),
      ),
    );
  const kept: KeptWorktree[] = [];
  for (const thread of holders) {
    const left = await freeLaneWorktree(ports, thread, browserEvents);
    if (left) kept.push(left);
  }
  return kept;
}

/** One worktree of `freeLaneBranch`: the worktree it left in place, or null. */
async function freeLaneWorktree(
  ports: RunnerPorts,
  thread: RunWorktreeRow,
  browserEvents: BrowserEventsPort | undefined,
): Promise<KeptWorktree | null> {
  if (!thread.projectId || !thread.worktreePath) return null;
  const { id, projectId, worktreePath, branch } = thread;
  const workspace = { id, projectId, worktreePath, branch };
  const keptWith = (unsaved: UnsavedWork | null, error?: string): KeptWorktree => {
    log.warn('A lane could not free a worktree that holds its branch', {
      namespace: 'factory',
      threadId: id,
      worktreePath,
      error: error ?? 'unsaved work',
    });
    return {
      threadId: id,
      worktreePath,
      dirtyFileCount: unsaved?.dirtyFileCount ?? 0,
      unpushedCommitCount: unsaved?.unpushedCommitCount ?? 0,
    };
  };
  const removed = await removeUnchangedWorktree(ports, thread.userId, workspace, {
    deleteBranch: true,
    reason: 'factory-retried',
  });
  if (removed.isErr()) return keptWith(null, removed.error);
  if (removed.value) {
    if (removed.value.dirtyFileCount > 0) return keptWith(removed.value);
    // Commits only: they stay on the local branch, so the folder can go. The
    // thread is idle, so no file appears between the reading above and this.
    const folder = await requestThreadWorkspaceCleanup(ports, {
      userId: thread.userId,
      thread: workspace,
      deleteBranch: false,
      reason: 'factory-retried',
      origin: 'system',
    });
    if (folder.isErr()) return keptWith(removed.value, String(folder.error));
  }
  await clearThreadWorkspace(id);
  browserEvents?.toUser(thread.userId, {
    type: 'thread:updated',
    threadId: id,
    data: { worktreePath: null, branch: null },
  });
  log.info("Freed a lane's branch from an earlier worktree", {
    namespace: 'factory',
    threadId: id,
    branch,
    keptLocalBranch: !!removed.value,
  });
  return null;
}

type RunWorktreeRow = {
  id: string;
  userId: string;
  projectId: string | null;
  worktreePath: string | null;
  branch: string | null;
};

/** The idle local worktrees on the run's branch or of its threads, except `keep`. */
const worktreesHoldingRun = (
  run: { runBranch: string; threadIds: string[] },
  keep: string[],
): Promise<RunWorktreeRow[]> =>
  db
    .select({
      id: threads.id,
      userId: threads.userId,
      projectId: threads.projectId,
      worktreePath: threads.worktreePath,
      branch: threads.branch,
    })
    .from(threads)
    .where(
      and(
        or(
          eq(threads.branch, run.runBranch),
          inArray(threads.id, run.threadIds.length > 0 ? run.threadIds : ['']),
        ),
        notInArray(threads.id, keep.length > 0 ? keep : ['']),
        eq(threads.mode, 'worktree'),
        ne(threads.runtime, 'sandbox'),
        isNotNull(threads.worktreePath),
        notInArray(threads.status, ACTIVE_STATUSES),
      ),
    );

/**
 * Remove one worktree for a retry, keeping the run's branch; the worktree it
 * left in place (unsaved work, runner did not answer), or null. With
 * `discardUnsaved` it is removed whatever it holds, and no branch is deleted.
 */
async function freeRunWorktree(
  ports: RunnerPorts,
  thread: RunWorktreeRow,
  runBranch: string,
  browserEvents: BrowserEventsPort | undefined,
  discardUnsaved: boolean,
): Promise<KeptWorktree | null> {
  if (!thread.projectId || !thread.worktreePath) return null;
  const { id, projectId, worktreePath, branch } = thread;
  const workspace = { id, projectId, worktreePath, branch };
  const removed = discardUnsaved
    ? (
        await requestThreadWorkspaceCleanup(ports, {
          userId: thread.userId,
          thread: workspace,
          deleteBranch: false,
          reason: 'factory-retried',
          origin: 'user',
        })
      ).map(() => null)
    : await removeUnchangedWorktree(ports, thread.userId, workspace, {
        deleteBranch: branch !== runBranch,
        reason: 'factory-retried',
      });
  if (removed.isErr() || removed.value) {
    const unsaved = removed.isOk() ? removed.value : null;
    log.warn('A retry could not free a factory run worktree', {
      namespace: 'factory',
      threadId: id,
      worktreePath,
      error: removed.isErr() ? removed.error : 'unsaved work',
    });
    return {
      threadId: id,
      worktreePath,
      dirtyFileCount: unsaved?.dirtyFileCount ?? 0,
      unpushedCommitCount: unsaved?.unpushedCommitCount ?? 0,
    };
  }
  await clearThreadWorkspace(id);
  browserEvents?.toUser(thread.userId, {
    type: 'thread:updated',
    threadId: id,
    data: { worktreePath: null, branch: null },
  });
  log.info('Freed a factory run worktree for a retry', {
    namespace: 'factory',
    threadId: id,
    branch,
    discardedUnsaved: discardUnsaved,
  });
  return null;
}

/**
 * Archive the threads a retry replaced: the run no longer records them, and a
 * new agent thread with the same title takes their place. Left in the list,
 * the old failed thread looks like the run's (and deleting it looks like it
 * did nothing). A thread a member is still running is left alone.
 */
export async function archiveReplacedFactoryThreads(
  threadIds: string[],
  browserEvents?: BrowserEventsPort,
): Promise<void> {
  if (threadIds.length === 0) return;
  const rows = await db
    .select({ id: threads.id, userId: threads.userId })
    .from(threads)
    .where(
      and(
        inArray(threads.id, [...new Set(threadIds)]),
        eq(threads.archived, 0),
        notInArray(threads.status, ACTIVE_STATUSES),
      ),
    );
  if (rows.length === 0) return;
  await db
    .update(threads)
    .set({ archived: 1 })
    .where(
      inArray(
        threads.id,
        rows.map((row) => row.id),
      ),
    );
  for (const row of rows) {
    browserEvents?.toUser(row.userId, {
      type: 'thread:updated',
      threadId: row.id,
      data: { archived: 1 },
    });
  }
  log.info('Archived factory threads a retry replaced', {
    namespace: 'factory',
    threadIds: rows.map((row) => row.id),
  });
}

/** A worktree the cleanup left in place because removing it would lose work. */
export interface KeptWorktree {
  threadId: string;
  worktreePath: string;
  dirtyFileCount: number;
  unpushedCommitCount: number;
}

const removeUnchangedResponse = z.object({
  removed: z.boolean(),
  dirtyFileCount: z.number().optional(),
  unpushedCommitCount: z.number().optional(),
});

/**
 * Ask the thread's runner to remove its worktree unless work would be lost with
 * it (`POST /api/worktrees/remove-unchanged`). Answers the unsaved work the
 * runner kept the worktree for, or null when it removed it.
 */
async function removeUnchangedWorktree(
  ports: RunnerPorts,
  userId: string,
  thread: { id: string; projectId: string; worktreePath: string; branch: string | null },
  options: { deleteBranch?: boolean; reason?: WorkspaceCleanupReason } = {},
): Promise<Result<UnsavedWork | null, string>> {
  const { deleteBranch = true, reason = 'factory-no-change' } = options;
  const sent = await sendToThreadRunner(ports, userId, {
    method: 'POST',
    path: '/api/worktrees/remove-unchanged',
    query: { threadId: thread.id, projectId: thread.projectId },
    body: {
      projectId: thread.projectId,
      worktreePath: thread.worktreePath,
      branchName: thread.branch ?? undefined,
      deleteBranch: deleteBranch && !!thread.branch,
      reason,
      threadId: thread.id,
    },
  });
  return sent.map(unsavedWorkOf).mapErr((error) => error.message);
}

type UnsavedWork = { dirtyFileCount: number; unpushedCommitCount: number };

/**
 * The unsaved work a `remove-unchanged` answer reports, or null when the runner
 * removed the worktree. An answer that does not say `removed: true` is read as
 * kept: the thread must go on pointing at a worktree that may still exist.
 */
function unsavedWorkOf(body: string | null): UnsavedWork | null {
  const parsed = parseStoredJson(removeUnchangedResponse, body ?? '{}', 'remove-unchanged');
  if (parsed.ok && parsed.value.removed) return null;
  return {
    dirtyFileCount: parsed.ok ? (parsed.value.dirtyFileCount ?? 0) : 0,
    unpushedCommitCount: parsed.ok ? (parsed.value.unpushedCommitCount ?? 0) : 0,
  };
}

/** Stop a regression proof job on the thread's runner (best effort: a failure is logged). */
export function cancelRegressionProofOnRunner(
  ports: RunnerPorts,
  userId: string,
  threadId: string,
  proofId: string,
): Promise<void> {
  return cancelRunnerJob(
    ports,
    userId,
    `/api/threads/${threadId}/regression-proof/${proofId}`,
    'a regression proof',
  );
}
