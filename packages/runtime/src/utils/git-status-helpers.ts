/**
 * Shared git-status helpers used by route handlers and event handlers.
 */

import { getCurrentBranch, type BranchPRInfo } from '@funny/core/git';
import type { GitCheckoutChange, GitCheckoutFact, WSGitStatusData } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { checkoutKey, rootCheckoutKey } from '@funny/shared/git-checkout';

import { log } from '../lib/logger.js';
import type { HandlerServiceContext } from '../services/handlers/types.js';
import { getCachedPR, getLastKnownPR, schedulePRLookup } from '../services/pr-info-cache.js';
import { isScratchThread, runsInSandbox } from '../services/thread-context.js';

/** Compute a stable cache key that groups threads sharing the same git working state. */
export function computeBranchKey(thread: {
  id: string;
  projectId: string;
  mode?: string | null;
  branch?: string | null;
  worktreePath?: string | null;
  baseBranch?: string | null;
  mergedAt?: string | null;
  runtime?: string | null;
}): string {
  // Sandbox threads: unique per thread — their checkout is on the sandbox
  // runner, never the project directory the local threads share.
  if (runsInSandbox(thread)) return `sb:${thread.id}`;
  // Merged threads (worktree cleaned up, mergedAt set): unique per thread
  if (!thread.branch && !thread.worktreePath && thread.baseBranch && thread.mergedAt)
    return `tid:${thread.id}`;
  // Worktree threads: always unique per thread — each worktree has its own
  // working directory so even threads on the same branch have independent state.
  // Use `mode` as the primary signal (worktreePath may be null if the worktree
  // was cleaned up but the thread hasn't been archived yet).
  if ((thread.mode === 'worktree' || thread.worktreePath) && thread.branch)
    return `wt:${thread.projectId}:${thread.branch}:${thread.id}`;
  // Local threads with a branch: group by project + branch (they share the project cwd)
  if (thread.branch) return `${thread.projectId}:${thread.branch}`;
  // Local threads without a branch: group by project
  return thread.projectId;
}

/** The folder a thread works in, as a notice names it: none for a thread without one. */
export function changedCheckouts(
  thread: Parameters<typeof computeBranchKey>[0] & Parameters<typeof isScratchThread>[0],
  ...changed: GitCheckoutFact[]
): GitCheckoutChange[] {
  const key = checkoutKey({
    id: thread.id,
    projectId: thread.projectId,
    mode: thread.mode,
    worktreePath: thread.worktreePath,
    sandbox: runsInSandbox(thread),
    scratch: isScratchThread(thread),
    // The key is for the owner, on whose machine the folder is.
    shared: false,
  });
  return key ? [{ key, changed }] : [];
}

/** The project's own folder, as a notice names it. */
export function changedProjectFolder(
  projectId: string,
  ...changed: GitCheckoutFact[]
): GitCheckoutChange[] {
  return [{ key: rootCheckoutKey(projectId), changed }];
}

/** The branch checked out in `cwd`; null when unknown or HEAD is detached. */
async function checkoutBranch(cwd: string): Promise<string | null> {
  const result = await getCurrentBranch(cwd);
  if (result.isErr()) return null;
  const name = result.value.trim();
  return name && name !== 'HEAD' ? name : null;
}

/**
 * Fetch fresh git status for a thread and emit it via WebSocket.
 * Shared by the debounced git-changed handler, the agent-completed handler,
 * and agent-message-handler's emitGitStatus method. Settles once the local
 * status is sent: a pull request not known yet follows as a `prOnly` message.
 */
// fallow-ignore-next-line complexity
export async function emitGitStatusForThread(
  opts: {
    threadId: string;
    userId: string;
    worktreePath?: string | null;
    cwd?: string | null;
    /** Optional GH_TOKEN env for PR detection on private repos */
    ghEnv?: Record<string, string>;
    /**
     * Allow rewriting `thread.branch` to match the current checkout when they
     * diverge. Only safe when the caller has evidence that THIS thread's agent
     * just ran a checkout (e.g., a Bash tool call). With multiple local threads
     * sharing one working directory, blindly trusting the current branch lets
     * one thread's checkout corrupt sibling threads' branch identity.
     */
    detectBranchDrift?: boolean;
  },
  ctx: HandlerServiceContext,
): Promise<void> {
  if (!opts.worktreePath && !opts.cwd) return;

  const thread = await ctx.getThread(opts.threadId);
  if (!thread) return;

  // The worktree the thread has now: an event from before it had one names the
  // project's folder, whose branch is not the thread's.
  const effectiveCwd = thread.worktreePath ?? opts.worktreePath ?? opts.cwd;
  if (!effectiveCwd) return;

  const project = await ctx.getProject(thread.projectId);
  if (!project) return;

  // ── Branch drift detection ─────────────────────────────────────
  // A worktree is the thread's own checkout, so its HEAD is the thread's
  // branch whoever moved it (the agent, a terminal, a `git branch -m`): the
  // stored branch follows it on every status. A local thread shares the
  // project folder with its siblings, so only a checkout its own agent just
  // ran may rewrite its branch (`detectBranchDrift`).
  let branch = thread.branch;
  if (thread.worktreePath || opts.detectBranchDrift) {
    const current = await checkoutBranch(effectiveCwd);
    if (current && current !== thread.branch) {
      await ctx.updateThread(opts.threadId, { branch: current });
      ctx.emitToUser(opts.userId, {
        type: 'thread:updated',
        threadId: opts.threadId,
        data: { branch: current },
      });
      ctx.log(`Branch changed for thread ${opts.threadId}: ${thread.branch} → ${current}`);
      branch = current;
    }
  }

  const branchForPR = branch || thread.baseBranch;

  // The files changed by themselves, so the status waits for a new scan and
  // nobody else does: the Changes list keeps the last one meanwhile, and is told
  // when it was wrong. A change funny made called `invalidateCheckout` itself.
  const summaryResult = await ctx.getGitStatusSummary(
    effectiveCwd,
    thread.baseBranch ?? undefined,
    project.path,
    { fresh: true },
  );

  if (summaryResult.isErr()) {
    ctx.log(
      `Failed to get git status for thread ${opts.threadId}: [${summaryResult.error.type}] ${summaryResult.error.message}`,
    );
    return;
  }

  const summary = summaryResult.value;
  const send = (pr: BranchPRInfo | null | undefined, about: Omit<WSGitStatusData, 'statuses'>) => {
    const status = {
      threadId: opts.threadId,
      branchKey: computeBranchKey(thread),
      state: ctx.deriveGitSyncState(summary),
      ...summary,
      prNumber: pr?.prNumber,
      prUrl: pr?.prUrl,
      prState: pr?.prState,
      ...(pr === undefined && { prUnknown: true }),
    };
    ctx.emitToUser(opts.userId, {
      type: 'git:status',
      threadId: opts.threadId,
      data: { ...about, statuses: [status] },
    });
  };

  // GitHub answers later, in a message of its own: the local counts never wait
  // for it, and the last known pull request stays shown meanwhile. When none is
  // known, the status says so, and a view keeps the badge it has.
  send(branchForPR ? getLastKnownPR(project.path, branchForPR) : null, {
    checkouts: changedCheckouts(thread, 'files', 'commits'),
  });
  if (!branchForPR || getCachedPR(project.path, branchForPR) !== undefined) return;
  const sendAnswer = async (pr: BranchPRInfo | null) => {
    // The thread may be on another branch by now, with a pull request of its own.
    const now = await ctx.getThread(opts.threadId);
    if (now && (now.branch || now.baseBranch) === branchForPR) send(pr, { prOnly: true });
  };
  void schedulePRLookup({
    projectPath: project.path,
    branch: branchForPR,
    ghEnv: opts.ghEnv,
    onUpdate: (pr) => {
      sendAnswer(pr).catch((error) => {
        log.warn('Could not send the pull request of a thread', {
          namespace: 'git-status',
          threadId: opts.threadId,
          error: errorMessage(error),
        });
      });
    },
  });
}
