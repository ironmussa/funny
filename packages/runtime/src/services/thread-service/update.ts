/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: thread:stage-changed
 */

import {
  findWorktreeForBranch,
  getCurrentBranch,
  git,
  isSafeGitRefArg,
  revertFiles,
} from '@funny/core/git';
import type { AgentModel, PermissionMode, ThreadStage, ThreadStatus } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_PERMISSION_MODE } from '@funny/shared/models';
import { isThreadStatus } from '@funny/shared/thread-machine';
import { ok, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { hydrateReferencedFiles } from '../../utils/file-mentions.js';
import { startAgent, stopAgent, isAgentRunning } from '../agent-runner-control.js';
import { discardTracked, threadTarget } from '../git-destructive.js';
import type { IProjectRepository, RuntimeThreadUpdate } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import { isScratchThread } from '../thread-context.js';
import { threadEventBus } from '../thread-event-bus.js';
import * as tm from '../thread-manager.js';
import { forEachThreadMessagePage } from '../thread-message-pages.js';
import { wsBroker } from '../ws-broker.js';
import { carryThreadChanges, threadEditedPaths, type LeftFile } from './carry-changes.js';
import { ThreadServiceError, emitAgentFailed, emitThreadUpdated, slugifyTitle } from './helpers.js';
import { copyThreadUploads } from './staged-uploads.js';
import { recordPreparedWorktree, worktreeStepLog } from './worktree-created-event.js';
import { prepareWorktree } from './worktree-preparation.js';

// ── Update Thread (stage transitions, archive) ──────────────────

export interface UpdateThreadParams {
  threadId: string;
  userId: string;
  title?: string;
  archived?: boolean;
  pinned?: boolean;
  stage?: string;
}

export function updateThread(
  params: UpdateThreadParams,
): ResultAsync<Awaited<ReturnType<typeof updateThreadImpl>>, ThreadServiceError> {
  return ResultAsync.fromPromise(updateThreadImpl(params), (err) =>
    err instanceof ThreadServiceError ? err : new ThreadServiceError(String(err), 500),
  );
}

async function updateThreadImpl(params: UpdateThreadParams) {
  const thread = await tm.getThread(params.threadId);
  if (!thread) throw new ThreadServiceError('Thread not found', 404);

  const updates: RuntimeThreadUpdate = {};
  if (params.title !== undefined) {
    updates.title = params.title;
  }
  if (params.archived !== undefined) {
    updates.archived = params.archived ? 1 : 0;
  }
  if (params.pinned !== undefined) {
    updates.pinned = params.pinned ? 1 : 0;
  }
  if (params.stage !== undefined) {
    updates.stage = params.stage;
  }

  const fromStage = thread.stage;

  // Archiving removes a worktree thread's workspace on the server's request
  // (track-funny-actions, design D8: `DELETE /api/worktrees` from
  // `server/services/thread-workspace-cleanup.ts`), not here.

  if (Object.keys(updates).length > 0) {
    await tm.updateThread(params.threadId, updates);
  }

  // Emit stage-changed events
  const project = await getServices().projects.getProject(thread.projectId);
  const eventPathResult = await getServices().projects.resolveProjectPath(
    thread.projectId,
    thread.userId,
  );
  const eventCwd =
    thread.worktreePath ?? (eventPathResult.isOk() ? eventPathResult.value : (project?.path ?? ''));
  const eventCtx = {
    threadId: params.threadId,
    projectId: thread.projectId,
    userId: thread.userId,
    worktreePath: thread.worktreePath ?? null,
    cwd: eventCwd,
  };
  if (params.archived) {
    threadEventBus.emit('thread:stage-changed', {
      ...eventCtx,
      // SAFETY: threads.stage is only written from ThreadStage values (the create schemas,
      // threadStageSchema updates and the stage machine), so the stored string is one.
      fromStage: fromStage as ThreadStage,
      toStage: 'archived',
    });
  } else if (params.stage && params.stage !== fromStage) {
    threadEventBus.emit('thread:stage-changed', {
      ...eventCtx,
      // SAFETY: threads.stage is only written from ThreadStage values (the create schemas,
      // threadStageSchema updates and the stage machine), so the stored string is one.
      fromStage: fromStage as ThreadStage,
      // SAFETY: not checked here: the stage comes from the pipeline set_stage action,
      // which names a ThreadStage; it is forwarded unchanged, as the stored update is.
      toStage: params.stage as ThreadStage,
    });
  }

  // Auto-start agent when idle thread is moved to in_progress
  if (params.stage === 'in_progress' && thread.status === 'idle' && thread.initialPrompt) {
    if (project) {
      await autoStartIdleThread(params.threadId, thread, project);
    }
  }

  return await tm.getThread(params.threadId);
}

// ── Auto-start idle thread ──────────────────────────────────────

/**
 * The prompt a backlog thread starts with: its path-only references are
 * inlined now (resolved against the project checkout, where they were picked
 * and where staged uploads were adopted), and its uploads are copied into
 * `cwd` when the agent runs elsewhere (a worktree) so it can Read them.
 */
async function startPromptForIdleThread(
  threadId: string,
  prompt: string,
  projectPath: string,
  cwd: string,
): Promise<string> {
  if (cwd !== projectPath) {
    const copied = await copyThreadUploads(projectPath, cwd, threadId);
    if (copied.isErr()) {
      log.warn('Failed to copy uploads into worktree', {
        namespace: 'agent',
        threadId,
        error: copied.error.message,
      });
    }
  }
  return hydrateReferencedFiles(prompt, projectPath);
}

async function autoStartIdleThread(
  threadId: string,
  thread: NonNullable<Awaited<ReturnType<typeof tm.getThread>>>,
  project: NonNullable<Awaited<ReturnType<IProjectRepository['getProject']>>>,
): Promise<void> {
  // Resolve per-user path (owner uses project.path, member uses localPath)
  const pathResult = await getServices().projects.resolveProjectPath(project.id, thread.userId);
  if (pathResult.isErr()) {
    log.error('Cannot resolve project path for idle thread', {
      namespace: 'agent',
      threadId,
      error: pathResult.error.message,
    });
    await tm.updateThread(threadId, { status: 'failed', completedAt: new Date().toISOString() });
    emitAgentFailed(thread.userId, threadId);
    return;
  }
  const projectPath = pathResult.value;

  // The branch of a worktree thread whose worktree is not created yet (deferred setup).
  const setupBranch = thread.mode === 'worktree' && !thread.worktreePath ? thread.branch : null;

  if (setupBranch) {
    // Deferred worktree setup: create worktree first, then start agent
    await tm.updateThread(threadId, { status: 'setting_up' });
    emitThreadUpdated(thread.userId, threadId, { status: 'setting_up', stage: 'in_progress' });

    // Background: create worktree, run post-create, then start agent
    void (async () => {
      const steps = worktreeStepLog();
      try {
        const wtResult = await prepareWorktree({
          projectPath,
          branchName: setupBranch,
          baseBranch: thread.baseBranch || undefined,
          userId: thread.userId,
          threadId,
          flow: 'idle-start',
          projectId: thread.projectId,
          observe: steps.observe,
        });
        const worktree = { branch: setupBranch, baseBranch: thread.baseBranch || undefined };
        await recordPreparedWorktree(
          thread.userId,
          threadId,
          { ...worktree, steps: steps.list() },
          wtResult,
        );
        if (wtResult.isErr()) {
          await tm.updateThread(threadId, { status: 'failed' });
          emitThreadUpdated(thread.userId, threadId, { status: 'failed' });
          return;
        }
        const wtPath = wtResult.value;

        // Update thread with worktree info
        await tm.updateThread(threadId, { worktreePath: wtPath, status: 'pending' });
        wsBroker.emitToUser(thread.userId, {
          type: 'worktree:setup_complete',
          threadId,
          data: { branch: setupBranch, worktreePath: wtPath },
        });
        emitThreadUpdated(thread.userId, threadId, {
          status: 'pending',
          branch: thread.branch,
          worktreePath: wtPath,
        });

        // Start agent
        const { messages: draftMessages } = await tm.getThreadMessages({ threadId, limit: 1 });
        const draftMsg = draftMessages[0];
        // SAFETY: messages.images is the JSON text column written by insertMessage; the
        // truthiness check leaves only a non-empty string.
        const draftImages = draftMsg?.images ? JSON.parse(draftMsg.images as string) : undefined;
        const started = await startAgent(
          threadId,
          await startPromptForIdleThread(threadId, thread.initialPrompt!, projectPath, wtPath),
          wtPath,
          // SAFETY: threads.model / projects.default_model hold ids validated by
          // agentModelSchema; ids of dynamic-catalog providers (pi, cursor, ...) are not in
          // the AgentModel union and are passed through unchanged by resolveModelId.
          (thread.model || project.defaultModel || DEFAULT_MODEL) as AgentModel,
          // SAFETY: threads.permission_mode is only written from permissionModeSchema-
          // validated input, whose values are exactly the PermissionMode union.
          (thread.permissionMode || DEFAULT_PERMISSION_MODE) as PermissionMode,
          draftImages,
          undefined,
          undefined,
          thread.provider || project.defaultProvider || DEFAULT_PROVIDER,
          undefined,
          !!draftMsg,
        );
        if (started.isErr()) throw new Error(started.error.message);
      } catch (err) {
        log.error('Failed to setup worktree and start agent', {
          namespace: 'agent',
          threadId,
          error: err,
        });
        await tm.updateThread(threadId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
        });
        emitAgentFailed(thread.userId, threadId);
      }
    })();
  } else {
    // Worktree already exists or local mode: start agent directly
    let cwd = thread.worktreePath || projectPath;

    // Check if local mode needs branch checkout (synchronous, no setting_up UI).
    // isSafeGitRefArg: baseBranch is user-supplied and passed positionally to
    // fetch/checkout below, so it must never be parseable as an option.
    const needsCheckout =
      !thread.worktreePath &&
      isSafeGitRefArg(thread.baseBranch) &&
      thread.branch &&
      thread.baseBranch !== thread.branch;

    if (needsCheckout) {
      const existingWorktree = await findWorktreeForBranch(projectPath, thread.baseBranch!);
      if (existingWorktree.isOk() && existingWorktree.value) {
        cwd = existingWorktree.value;
        await tm.updateThread(threadId, { branch: thread.baseBranch, worktreePath: cwd });
        emitThreadUpdated(thread.userId, threadId, {
          branch: thread.baseBranch,
          worktreePath: cwd,
        });
      } else {
        const fetchResult = await git(['fetch', 'origin', thread.baseBranch!], projectPath);
        if (fetchResult.isErr()) {
          log.warn('Failed to fetch branch for idle thread checkout (non-fatal)', {
            namespace: 'agent',
            threadId,
            error: fetchResult.error.message,
          });
        }
        const checkoutResult = await git(['checkout', thread.baseBranch!], projectPath);
        if (checkoutResult.isErr()) {
          log.error('Failed to checkout branch for idle thread', {
            namespace: 'agent',
            threadId,
            error: checkoutResult.error.message,
          });
          await tm.updateThread(threadId, {
            status: 'failed',
            completedAt: new Date().toISOString(),
          });
          emitAgentFailed(thread.userId, threadId);
          return;
        }
        await tm.updateThread(threadId, { branch: thread.baseBranch });
        // Fall through to normal agent start below
      }
    }

    const { messages: draftMessages } = await tm.getThreadMessages({ threadId, limit: 1 });
    const draftMsg = draftMessages[0];
    // SAFETY: messages.images is the JSON text column written by insertMessage; the
    // truthiness check leaves only a non-empty string.
    const draftImages = draftMsg?.images ? JSON.parse(draftMsg.images as string) : undefined;
    const startPrompt = await startPromptForIdleThread(
      threadId,
      thread.initialPrompt!,
      projectPath,
      cwd,
    );
    void startAgent(
      threadId,
      startPrompt,
      cwd,
      // SAFETY: threads.model / projects.default_model hold ids validated by
      // agentModelSchema; ids of dynamic-catalog providers (pi, cursor, ...) are not in
      // the AgentModel union and are passed through unchanged by resolveModelId.
      (thread.model || project.defaultModel || DEFAULT_MODEL) as AgentModel,
      // SAFETY: threads.permission_mode is only written from permissionModeSchema-validated
      // input, whose values are exactly the PermissionMode union.
      (thread.permissionMode || DEFAULT_PERMISSION_MODE) as PermissionMode,
      draftImages,
      undefined,
      undefined,
      thread.provider || project.defaultProvider || DEFAULT_PROVIDER,
      undefined,
      !!draftMsg,
    ).match(
      () => undefined,
      async (error) => {
        log.error('Failed to auto-start agent for idle thread', {
          namespace: 'agent',
          threadId,
          error: error.message,
        });
        await tm.updateThread(threadId, {
          status: 'failed',
          completedAt: new Date().toISOString(),
        });
        emitAgentFailed(thread.userId, threadId);
      },
    );
  }
}

// ── Convert Local Thread to Worktree ────────────────────────

export function convertToWorktree(
  threadId: string,
  userId: string,
  baseBranch?: string,
): ResultAsync<void, ThreadServiceError> {
  return ResultAsync.fromPromise(convertToWorktreeImpl(threadId, userId, baseBranch), (err) =>
    err instanceof ThreadServiceError ? err : new ThreadServiceError(String(err), 500),
  );
}

/**
 * The status a thread returns to once its worktree is ready. Converting starts
 * no agent, so the thread goes back to where it was instead of `pending`,
 * which the UI shows as a launch in progress. An agent the conversion stopped
 * leaves the thread `stopped`.
 */
function statusAfterConvert(
  prior: string | null | undefined,
  agentWasRunning: boolean,
): ThreadStatus {
  if (!prior || !isThreadStatus(prior)) return agentWasRunning ? 'stopped' : 'pending';
  if (agentWasRunning || prior === 'running' || prior === 'waiting') return 'stopped';
  if (prior === 'setting_up') return 'pending';
  return prior;
}

/** Where a local thread's worktree goes: the branch, its base, and the project checkout. */
interface ConvertTarget {
  thread: NonNullable<Awaited<ReturnType<typeof tm.getThread>>>;
  projectPath: string;
  branchName: string;
  baseBranch: string | undefined;
}

/** The thread `threadId`, when it is a local project thread without a worktree yet. */
async function requireLocalProjectThread(threadId: string) {
  const thread = await tm.getThread(threadId);
  if (!thread) throw new ThreadServiceError('Thread not found', 404);
  if (isScratchThread(thread) || !thread.projectId) {
    throw new ThreadServiceError('A scratch thread has no repository to make a worktree of', 400);
  }
  if (thread.mode !== 'local') {
    throw new ThreadServiceError('Thread is already in worktree mode', 400);
  }
  if (thread.worktreePath) {
    throw new ThreadServiceError('Thread already has a worktree', 400);
  }
  return thread;
}

/** The given base branch, else the branch the project checkout is on. */
async function baseBranchFor(projectPath: string, baseBranch?: string) {
  const given = baseBranch?.trim();
  if (given) return given;
  const current = await getCurrentBranch(projectPath);
  return current.isOk() ? current.value : undefined;
}

/** Check that `threadId` can move to a worktree, and name the branch it moves to. */
async function resolveConvertTarget(
  threadId: string,
  userId: string,
  baseBranch?: string,
): Promise<ConvertTarget> {
  const thread = await requireLocalProjectThread(threadId);
  const project = await getServices().projects.getProject(thread.projectId);
  if (!project) throw new ThreadServiceError('Project not found', 404);

  const pathResult = await getServices().projects.resolveProjectPath(thread.projectId, userId);
  if (pathResult.isErr()) throw new ThreadServiceError(pathResult.error.message, 400);
  const projectPath = pathResult.value;

  // Same pattern as createAndStartThread.
  const slug = slugifyTitle(thread.title || 'thread');
  const branchName = `${slugifyTitle(project.name)}/${slug}-${threadId.slice(0, 6)}`;
  return {
    thread,
    projectPath,
    branchName,
    baseBranch: await baseBranchFor(projectPath, baseBranch),
  };
}

/**
 * The fields that make a thread run in its new worktree. The session is
 * cleared and context recovery flagged: the old session lived in the project
 * directory, so the next start rebuilds the conversation in the worktree.
 */
function worktreeFields(target: ConvertTarget, worktreePath: string) {
  return {
    mode: 'worktree' as const,
    branch: target.branchName,
    baseBranch: target.baseBranch,
    worktreePath,
    sessionId: null,
    contextRecoveryReason: 'worktree-convert',
  };
}

function announceWorktree(
  userId: string,
  threadId: string,
  target: ConvertTarget,
  worktreePath: string,
  extra: { status?: ThreadStatus } = {},
): void {
  announceSetupComplete(userId, threadId, target, worktreePath);
  announceMoved(userId, threadId, target, worktreePath, extra);
}

/** The setup has ended: the client clears the thread's live setup steps. */
function announceSetupComplete(
  userId: string,
  threadId: string,
  target: ConvertTarget,
  worktreePath: string,
): void {
  wsBroker.emitToUser(userId, {
    type: 'worktree:setup_complete',
    threadId,
    data: { branch: target.branchName, worktreePath },
  });
}

/** The thread now runs in its worktree. */
function announceMoved(
  userId: string,
  threadId: string,
  target: ConvertTarget,
  worktreePath: string,
  extra: { status?: ThreadStatus } = {},
): void {
  emitThreadUpdated(userId, threadId, {
    mode: 'worktree',
    branch: target.branchName,
    baseBranch: target.baseBranch,
    worktreePath,
    ...extra,
  });
}

async function convertToWorktreeImpl(
  threadId: string,
  userId: string,
  baseBranch?: string,
): Promise<void> {
  const target = await resolveConvertTarget(threadId, userId, baseBranch);
  const { thread, projectPath, branchName } = target;

  // Stop the agent if running
  const agentWasRunning = isAgentRunning(threadId);
  const settledStatus = statusAfterConvert(thread.status, agentWasRunning);
  if (agentWasRunning) {
    const stopped = await stopAgent(threadId);
    if (stopped.isErr()) {
      log.warn('Failed to stop agent during convert-to-worktree', {
        namespace: 'thread-service',
        threadId,
        error: stopped.error.message,
      });
    }
  }

  // Set status to setting_up
  await tm.updateThread(threadId, { status: 'setting_up' });
  emitThreadUpdated(userId, threadId, { status: 'setting_up' });

  // Background: create worktree, run post-create commands, update thread
  void (async () => {
    try {
      const wtResult = await prepareWorktree({
        projectPath,
        branchName,
        baseBranch: target.baseBranch,
        userId,
        threadId,
        flow: 'convert',
        projectId: thread.projectId,
      });
      if (wtResult.isErr()) {
        await tm.updateThread(threadId, { status: 'failed' });
        emitThreadUpdated(userId, threadId, { status: 'failed' });
        return;
      }
      const wtPath = wtResult.value;

      await tm.updateThread(threadId, { ...worktreeFields(target, wtPath), status: settledStatus });
      announceWorktree(userId, threadId, target, wtPath, { status: settledStatus });
    } catch (err) {
      log.error('Background convert-to-worktree failed', { threadId, error: String(err) });
      await tm.updateThread(threadId, { status: 'failed' });
      emitThreadUpdated(userId, threadId, { status: 'failed' });
    }
  })();
}

// ── Move a running thread to a worktree (its own agent asks) ─────────

/** One setup step of the worktree, as it ended. */
export interface WorktreeSetupStep {
  label: string;
  status: string;
}

export interface MovedToWorktree {
  branch: string;
  baseBranch?: string;
  worktreePath: string;
  /** The worktree was left by an earlier move of this thread that did not finish. */
  reused: boolean;
  /** The checkout's steps, as they ended. */
  steps: WorktreeSetupStep[];
  /**
   * Every step (checkout, ports, setup commands) once the setup ends, which it
   * does after this move resolves. Never rejects.
   */
  setup: Promise<WorktreeSetupStep[]>;
  /** Files the thread edited whose uncommitted changes moved to the worktree. */
  carried: string[];
  /** Files the thread edited that are still changed in the project checkout, with why. */
  left: LeftFile[];
}

/** Records each step's last state, in the order the steps first appeared. */
function stepRecorder() {
  const steps = new Map<string, WorktreeSetupStep>();
  return {
    observe: (step: string, label: string, status: string) => {
      steps.set(step, { label, status });
    },
    list: () => [...steps.values()],
  };
}

/**
 * Give a local thread its own worktree while its agent is running: the agent
 * asked for it through `funny_move_to_worktree`. Unlike `convertToWorktree`,
 * the agent is not stopped (it is the caller) and the thread's status is left
 * to its run.
 *
 * The thread moves as soon as the checkout exists; the setup commands
 * (`bun install`, which can take minutes) run after this resolves, and
 * `setup` tells when they end. Waiting for them made the tool call outlive
 * the agent's tool timeout, and a runner restart during them left the thread
 * in the project checkout with an orphan worktree. A worktree of the thread's
 * branch left that way is reused by the next move, and a branch left without
 * its worktree is checked out again.
 */
export function moveThreadToWorktree(
  threadId: string,
  userId: string,
  baseBranch?: string,
): ResultAsync<MovedToWorktree, ThreadServiceError> {
  return ResultAsync.fromPromise(moveThreadToWorktreeImpl(threadId, userId, baseBranch), (err) =>
    err instanceof ThreadServiceError ? err : new ThreadServiceError(String(err), 500),
  );
}

async function moveThreadToWorktreeImpl(
  threadId: string,
  userId: string,
  baseBranch?: string,
): Promise<MovedToWorktree> {
  const target = await resolveConvertTarget(threadId, userId, baseBranch);
  const leftover = await leftoverWorktree(target);
  const steps = stepRecorder();
  // The checkout's steps are read before the setup adds its own.
  let checkoutSteps: WorktreeSetupStep[] = [];
  let checkedOut: (worktreePath: string) => void = () => {};
  const checkout = new Promise<string>((resolve) => (checkedOut = resolve));
  const preparation = prepareWorktree({
    projectPath: target.projectPath,
    branchName: target.branchName,
    baseBranch: target.baseBranch,
    reuseExistingBranch: true,
    existingWorktreePath: leftover ?? undefined,
    userId,
    threadId,
    flow: 'convert',
    projectId: target.thread.projectId,
    observe: steps.observe,
    onCreated: async (worktreePath) => {
      await tm.updateThread(threadId, worktreeFields(target, worktreePath));
      announceMoved(userId, threadId, target, worktreePath);
      checkoutSteps = steps.list();
      checkedOut(worktreePath);
    },
  });

  // The checkout resolves first when it works; the preparation, when it fails.
  const moved = await Promise.race([checkout.then((path) => ok(path)), preparation]);
  if (moved.isErr()) throw new ThreadServiceError(moved.error.message, 400);
  const worktreePath = moved.value;

  const setup = preparation
    .then(
      () => undefined,
      (error) => {
        log.error('Worktree setup failed after the thread moved', {
          namespace: 'thread-service',
          threadId,
          error: String(error),
        });
      },
    )
    .then(() => {
      announceSetupComplete(userId, threadId, target, worktreePath);
      return steps.list();
    });
  const { carried, left } = await carryEditedFiles(
    threadId,
    userId,
    target.projectPath,
    worktreePath,
  );

  return {
    branch: target.branchName,
    baseBranch: target.baseBranch,
    worktreePath,
    reused: leftover !== null,
    steps: checkoutSteps,
    setup,
    carried,
    left,
  };
}

/**
 * The worktree of the thread's branch, when one exists outside the project
 * checkout: an earlier move of this thread created it and was cut off (a
 * runner restart) before the thread moved. The branch name carries the
 * thread's id, so no other thread owns it.
 */
async function leftoverWorktree(target: ConvertTarget): Promise<string | null> {
  const found = await findWorktreeForBranch(target.projectPath, target.branchName);
  if (found.isErr() || !found.value) return null;
  return comparablePath(found.value) === comparablePath(target.projectPath) ? null : found.value;
}

/** `path` with forward slashes, no trailing slash and one case (git lists `C:/…` on Windows). */
function comparablePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Move the uncommitted changes of the files the thread edited from the project
 * checkout to its new worktree; the checkout copies are discarded as an
 * undoable destructive action. Never fails the move: a file that cannot be
 * carried stays in the checkout and is reported.
 */
async function carryEditedFiles(
  threadId: string,
  userId: string,
  projectPath: string,
  worktreePath: string,
) {
  try {
    // Page through the history: only the edit tools' paths are kept.
    const edited = new Set<string>();
    await forEachThreadMessagePage(threadId, (messages) => {
      for (const file of threadEditedPaths(messages, projectPath)) edited.add(file);
    });
    const paths = [...edited].sort();
    const outcome = await carryThreadChanges({
      projectPath,
      worktreePath,
      paths,
      discard: async (files) => {
        const target = await threadTarget(userId, threadId, projectPath);
        const discarded = await discardTracked(target, files, () =>
          revertFiles(projectPath, files),
        );
        return discarded.isErr() ? discarded.error.message : null;
      },
    });
    log.info('Carried thread edits into the worktree', {
      namespace: 'thread-service',
      threadId,
      carried: outcome.carried.length,
      left: outcome.left.length,
    });
    return outcome;
  } catch (error) {
    log.warn('Could not carry thread edits into the worktree', {
      namespace: 'thread-service',
      threadId,
      error: errorMessage(error),
    });
    return { carried: [], left: [] };
  }
}
