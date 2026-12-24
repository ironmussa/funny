/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * A worktree thread whose checkout no longer exists (openspec
 * `missing-worktree-state`): its state, read from the repository when asked,
 * and the actions that bring it back.
 *
 * - `inspect`: the state (`present`, `restorable`, `integrated`, `lost`,
 *   `unknown`), decided by `decideWorktreeState` from what the repository
 *   still knows. Read only: opening a thread never restores or archives it.
 * - `restore`: Restore worktree (`restorable`) and Recover commits
 *   (recoverable `lost`, which first creates the branch at the recorded
 *   commit). The worktree is created at the thread's recorded path and the
 *   thread row is left as it is, so the agent's session resumes. A thread whose
 *   path funny cleared with its worktree gets a new path, and its next start
 *   rebuilds the context as in `continueInNewWorktree`.
 * - `continueInNewWorktree`: a new branch from the thread's base, for a
 *   thread whose branch is gone; the conversation is kept and the agent's next
 *   start rebuilds its context from it (`worktree-convert`).
 *
 * Each action re-reads the state first and refuses (409) one it no longer
 * allows. Worktrees are created only through `prepareWorktree`.
 */

import {
  git,
  readThreadWorktreeFacts,
  recordThreadHead,
  recreateBranch,
  type ThreadWorktreeFacts,
} from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import {
  allowsWorktreeAction,
  decideWorktreeState,
  isWorktreeRemoved,
  type WorktreeAction,
  type WorktreeState,
} from '@funny/shared/worktree-state';
import { ok, ResultAsync, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { isAgentRunning } from '../agent-runner-control.js';
import type { RuntimeThreadUpdate } from '../server-interfaces.js';
import { getServices } from '../service-registry.js';
import { isScratchThread } from '../thread-context.js';
import * as tm from '../thread-manager.js';
import { wsBroker } from '../ws-broker.js';
import {
  emitThreadUpdated,
  slugifyTitle,
  type ThreadUpdatedPayload,
  ThreadServiceError,
  toThreadServiceError,
} from './helpers.js';
import { prepareWorktree, type PrepareWorktreeParams } from './worktree-preparation.js';

/** The thread fields this module reads. */
export interface RecoveryThread {
  id: string;
  userId: string;
  projectId: string;
  title?: string | null;
  mode?: string | null;
  isScratch?: boolean;
  worktreePath?: string | null;
  runtime?: string | null;
  status?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
}

export interface WorktreeRecoveryDeps {
  getThread: (id: string) => Promise<RecoveryThread | null | undefined>;
  resolveProjectPath: (
    projectId: string,
    userId: string,
  ) => PromiseLike<Result<string, DomainError>>;
  projectName: (projectId: string) => Promise<string | null>;
  readFacts: typeof readThreadWorktreeFacts;
  recreateBranch: typeof recreateBranch;
  prepareWorktree: (params: PrepareWorktreeParams) => Promise<Result<string, DomainError>>;
  updateThread: (id: string, fields: RuntimeThreadUpdate) => Promise<void>;
  emitUpdated: (userId: string, threadId: string, fields: ThreadUpdatedPayload) => void;
  emitSetupComplete: (userId: string, threadId: string, branch: string, path: string) => void;
  recordHead: (worktreePath: string, threadId: string) => Promise<void>;
  isAgentRunning: (threadId: string) => boolean;
  branchExists: (projectPath: string, branch: string) => Promise<boolean>;
}

/** A worktree thread and its project checkout. */
interface Located {
  thread: RecoveryThread;
  projectPath: string;
}

const NOT_A_WORKTREE = 'This thread does not run in a worktree';
const NO_WORKTREE_YET = "This thread's worktree is not created yet";

function stateOf(thread: RecoveryThread, facts: ThreadWorktreeFacts): WorktreeState {
  return {
    ...decideWorktreeState(facts),
    worktreePath: thread.worktreePath ?? null,
    branch: thread.branch ?? null,
    baseBranch: thread.baseBranch ?? null,
    headCommit: facts.checkoutExists ? null : facts.headCommit,
  };
}

function refusal(state: WorktreeState, action: WorktreeAction): string {
  const verb = {
    restore: 'restored',
    recover: 'recovered',
    continue: 'continued',
    archive: 'archived',
  };
  return `The thread's worktree is ${state.state}; it cannot be ${verb[action]} now`;
}

export function createWorktreeRecovery(deps: WorktreeRecoveryDeps) {
  async function locate(threadId: string): Promise<Located> {
    const thread = await deps.getThread(threadId);
    if (!thread) throw new ThreadServiceError('Thread not found', 404);
    if (isScratchThread(thread) || !thread.projectId || thread.mode !== 'worktree') {
      throw new ThreadServiceError(NOT_A_WORKTREE, 400);
    }
    if (!thread.worktreePath && !isWorktreeRemoved(thread)) {
      throw new ThreadServiceError(NO_WORKTREE_YET, 400);
    }
    const projectPath = await deps.resolveProjectPath(thread.projectId, thread.userId);
    if (projectPath.isErr()) throw new ThreadServiceError(projectPath.error.message, 400);
    return { thread, projectPath: projectPath.value };
  }

  async function read({ thread, projectPath }: Located): Promise<WorktreeState> {
    const facts = await deps.readFacts(projectPath, {
      threadId: thread.id,
      worktreePath: thread.worktreePath ?? null,
      branch: thread.branch,
      baseBranch: thread.baseBranch,
    });
    if (facts.isErr()) throw new ThreadServiceError(facts.error.message, 500);
    return stateOf(thread, facts.value);
  }

  /** The state, after checking it still allows `action` (409 otherwise). */
  async function requireAction(located: Located, action: WorktreeAction): Promise<WorktreeState> {
    if (deps.isAgentRunning(located.thread.id)) {
      throw new ThreadServiceError('Stop the agent before changing its worktree', 409);
    }
    const state = await read(located);
    if (!allowsWorktreeAction(state, action)) {
      throw new ThreadServiceError(refusal(state, action), 409);
    }
    return state;
  }

  /**
   * Run `prepareWorktree` and resolve once the checkout exists; the setup
   * commands (`bun install`) go on after this resolves.
   */
  async function checkout(params: PrepareWorktreeParams): Promise<string> {
    let created: (path: string) => void = () => {};
    const ready = new Promise<string>((resolve) => (created = resolve));
    const preparation = deps.prepareWorktree({
      ...params,
      onCreated: async (path) => created(path),
    });
    void preparation.then((result) => {
      if (result.isOk()) {
        deps.emitSetupComplete(params.userId, params.threadId, params.branchName, result.value);
      }
    });
    // The checkout resolves first when it works; the preparation, when it fails.
    const first = await Promise.race([ready.then((path) => ok(path)), preparation]);
    if (first.isErr()) throw new ThreadServiceError(first.error.message, 400);
    return first.value;
  }

  /**
   * Point the thread at a checkout in another folder than its session's: the
   * next start rebuilds the conversation there.
   */
  async function moveThread(threadId: string, branch: string, path: string): Promise<void> {
    await deps.updateThread(threadId, {
      branch,
      worktreePath: path,
      sessionId: null,
      contextRecoveryReason: 'worktree-convert',
    });
  }

  /** The local branch the worktree is restored on, created again when it is not there. */
  async function branchToRestore(
    located: Located,
    action: WorktreeAction,
    state: WorktreeState,
  ): Promise<string> {
    const recover = action === 'recover';
    // The cleanup that deleted the branch cleared its name too: the recorded
    // commit comes back on a branch of its own.
    const branch = located.thread.branch ?? (recover ? await freshBranch(located) : null);
    if (!branch) throw new ThreadServiceError('The thread has no branch to restore', 409);
    if (recover || state.remoteOnly) {
      const recreated = await deps.recreateBranch(
        located.projectPath,
        branch,
        recover ? state.headCommit : null,
      );
      if (recreated.isErr()) throw new ThreadServiceError(recreated.error.message, 409);
    }
    return branch;
  }

  async function restoreImpl(threadId: string): Promise<WorktreeState> {
    const located = await locate(threadId);
    const { thread, projectPath } = located;
    const before = await read(located);
    const action: WorktreeAction = before.state === 'lost' ? 'recover' : 'restore';
    const state = await requireAction(located, action);
    const branch = await branchToRestore(located, action, state);
    const path = await checkout({
      projectPath,
      branchName: branch,
      baseBranch: thread.baseBranch ?? undefined,
      reuseExistingBranch: true,
      worktreePath: thread.worktreePath ?? undefined,
      userId: thread.userId,
      threadId,
      flow: 'restore',
      projectId: thread.projectId,
    });
    if (!thread.worktreePath) await moveThread(threadId, branch, path);
    await deps.recordHead(path, threadId);
    log.info('Restored a missing worktree', {
      namespace: 'worktree-recovery',
      threadId,
      action,
      worktreePath: path,
    });
    // With a recorded path the row is unchanged; the client re-reads.
    deps.emitUpdated(thread.userId, threadId, { worktreePath: path, branch });
    return read({ thread: { ...thread, branch, worktreePath: path }, projectPath });
  }

  /** A branch name for the thread that does not exist yet. */
  async function freshBranch(located: Located): Promise<string> {
    const { thread, projectPath } = located;
    const project = slugifyTitle((await deps.projectName(thread.projectId)) ?? 'project');
    const stem = `${project}/${slugifyTitle(thread.title || 'thread')}-${thread.id.slice(0, 6)}`;
    for (let n = 1; n < 100; n++) {
      const name = n === 1 ? stem : `${stem}-${n}`;
      if (!(await deps.branchExists(projectPath, name))) return name;
    }
    throw new ThreadServiceError('No free branch name for the thread', 409);
  }

  async function continueImpl(threadId: string): Promise<WorktreeState> {
    const located = await locate(threadId);
    await requireAction(located, 'continue');
    const { thread, projectPath } = located;
    const branch = await freshBranch(located);
    const path = await checkout({
      projectPath,
      branchName: branch,
      baseBranch: thread.baseBranch ?? undefined,
      userId: thread.userId,
      threadId,
      flow: 'convert',
      projectId: thread.projectId,
    });
    await moveThread(threadId, branch, path);
    deps.emitUpdated(thread.userId, threadId, { branch, worktreePath: path });
    await deps.recordHead(path, threadId);
    log.info('Continued a thread in a new worktree', {
      namespace: 'worktree-recovery',
      threadId,
      branch,
      worktreePath: path,
    });
    return read({ thread: { ...thread, branch, worktreePath: path }, projectPath });
  }

  return {
    inspect: (threadId: string) =>
      ResultAsync.fromPromise(
        locate(threadId).then((located) => read(located)),
        toThreadServiceError,
      ),
    restore: (threadId: string) =>
      ResultAsync.fromPromise(restoreImpl(threadId), toThreadServiceError),
    continueInNewWorktree: (threadId: string) =>
      ResultAsync.fromPromise(continueImpl(threadId), toThreadServiceError),
  };
}

async function recordHeadLogged(worktreePath: string, threadId: string): Promise<void> {
  const recorded = await recordThreadHead(worktreePath, threadId);
  if (recorded.isErr()) {
    log.warn('Could not record the thread head', {
      namespace: 'worktree-recovery',
      threadId,
      error: recorded.error.message,
    });
  }
}

const defaultDeps: WorktreeRecoveryDeps = {
  getThread: async (id) => tm.getThread(id),
  resolveProjectPath: (projectId, userId) =>
    getServices().projects.resolveProjectPath(projectId, userId),
  projectName: async (projectId) =>
    (await getServices().projects.getProject(projectId))?.name ?? null,
  readFacts: readThreadWorktreeFacts,
  recreateBranch,
  prepareWorktree,
  updateThread: async (id, fields) => {
    await tm.updateThread(id, fields);
  },
  emitUpdated: (userId, threadId, fields) => emitThreadUpdated(userId, threadId, fields),
  emitSetupComplete: (userId, threadId, branch, worktreePath) =>
    wsBroker.emitToUser(userId, {
      type: 'worktree:setup_complete',
      threadId,
      data: { branch, worktreePath },
    }),
  recordHead: recordHeadLogged,
  isAgentRunning,
  branchExists: async (projectPath, branch) =>
    (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], projectPath)).isOk(),
};

export const worktreeRecovery = createWorktreeRecovery(defaultDeps);
