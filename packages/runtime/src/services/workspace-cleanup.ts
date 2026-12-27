/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: ActivityTracker, CommandRunner, PtyManager, ProjectSearchRegistry
 *
 * The one runner module that removes a workspace (track-funny-actions, design
 * D3): a thread's worktree and branch, the orphan folders of a worktree base,
 * a branch on its own (locally or on origin), and a scratch thread's directory.
 * Every removal stops the commands and
 * closes the terminals running inside it first, validates the target, and is
 * recorded as one activity with its reason and the list of what it removed.
 *
 * `scripts/fitness/check-workspace-removal.ts` fails on any other runner code
 * that imports `removeWorktree`, `removeBranch` or `pruneOrphanWorktrees`.
 */
import { existsSync } from 'fs';
import { basename, normalize, resolve } from 'path';

import {
  branchRemovalFacts,
  checkWorktreePathInProject,
  deleteRemoteBranch,
  forgetGitWriteGeneration,
  forgetThreadHead,
  type GitIdentityOptions,
  invalidateStatusCache,
  isRegisteredWorktreePath,
  pruneOrphanWorktrees,
  pruneWorktreeRecords,
  removeBranch,
  removeTree,
  removeWorktree,
} from '@funny/core/git';
import type { ActivityEffect, ActivityOrigin } from '@funny/shared';
import type { WorkspaceCleanupReason } from '@funny/shared/activities';
import { badRequest, conflict, internal, type DomainError } from '@funny/shared/errors';
import { err, ok, ResultAsync, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import { isObject } from '../lib/value-guards.js';
import {
  recordActivity as defaultRecordActivity,
  trackActivity as defaultTrackActivity,
} from './activity-tracker.js';
import { removeThreadSecretFiles } from './agent-startup/secret-files.js';
import { stopCommandsByCwd } from './command-runner.js';
import { removeThreadCheckpoints } from './git-checkpoints.js';
import { stopLeftoverProcesses } from './leftover-processes.js';
import { projectSearchRegistry } from './project-search-registry.js';
import { killPtysUnderPath } from './pty-manager.js';
import { forgetProjectIndex } from './symbol-index-service.js';

export interface WorkspaceCleanupRequest {
  userId: string;
  projectId: string;
  projectPath: string;
  threadId?: string | null;
  worktreePath: string;
  branch?: string | null;
  deleteBranch: boolean;
  reason: WorkspaceCleanupReason;
  /** Default: `user` for a `manual` cleanup, `implicit` otherwise. */
  origin?: ActivityOrigin;
}

/** A branch deleted on its own, from the commit graph's menu. */
export interface BranchDeleteRequest {
  userId: string;
  projectId: string;
  projectPath: string;
  branch: string;
  where: 'local' | 'origin';
  /**
   * Local only: how many unmerged commits the user agreed to lose. An unmerged
   * branch is deleted only when this matches what it has now.
   */
  confirmedUnmergedCommits?: number;
  /** Origin only: the caller's git identity (its GitHub token). */
  identity?: GitIdentityOptions;
}

export interface CleanupOutcome {
  effects: ActivityEffect[];
}

export interface WorkspaceCleanupDeps {
  isRegisteredWorktreePath: typeof isRegisteredWorktreePath;
  checkWorktreePathInProject: typeof checkWorktreePathInProject;
  removeWorktree: typeof removeWorktree;
  removeBranch: typeof removeBranch;
  pruneOrphanWorktrees: typeof pruneOrphanWorktrees;
  pruneWorktreeRecords: typeof pruneWorktreeRecords;
  branchRemovalFacts: typeof branchRemovalFacts;
  deleteRemoteBranch: typeof deleteRemoteBranch;
  stopCommandsByCwd: (cwd: string) => Promise<string[]>;
  /** Stops what a thread's agent started inside a folder and left running. */
  stopLeftoverProcesses: (dir: string) => Promise<string[]>;
  killPtysUnderPath: (dir: string) => string[];
  invalidateSearchIndex: (cwd: string) => Promise<void>;
  /** Evicts the cached symbol index of a removed directory (#408). */
  forgetSymbolIndex: (dir: string) => void;
  /**
   * Drops what the git read caches keep for a removed directory: its status
   * and diff summaries and its write generation.
   */
  forgetGitCaches: (dir: string) => void;
  removeDirectory: (dir: string) => Promise<void>;
  pathExists: (path: string) => boolean;
  /** Drops a thread's rewind checkpoints from the project repository. */
  removeThreadCheckpoints: (projectPath: string, threadId: string) => Promise<number>;
  /** Drops a thread's recorded branch head (missing-worktree-state). */
  forgetThreadHead: (projectPath: string, threadId: string) => Promise<void>;
  /** Removes a thread's secret files (agent-secret-requests). */
  removeThreadSecretFiles: (userId: string, threadId: string) => Promise<void>;
  now: () => number;
  trackActivity: typeof defaultTrackActivity;
  recordActivity: typeof defaultRecordActivity;
}

function messageOf(cause: unknown): string {
  if (isObject(cause) && 'message' in cause) {
    return String(cause.message);
  }
  return String(cause);
}

const defaultDeps: WorkspaceCleanupDeps = {
  isRegisteredWorktreePath,
  checkWorktreePathInProject,
  removeWorktree,
  removeBranch,
  pruneOrphanWorktrees,
  pruneWorktreeRecords,
  branchRemovalFacts,
  deleteRemoteBranch,
  stopCommandsByCwd,
  stopLeftoverProcesses,
  killPtysUnderPath,
  invalidateSearchIndex: (cwd) =>
    projectSearchRegistry.invalidate(cwd).match(
      () => undefined,
      (error) => {
        log.warn('Failed to dispose workspace search index', {
          namespace: 'workspace-cleanup',
          error: error.message,
        });
      },
    ),
  forgetSymbolIndex: (dir) => {
    forgetProjectIndex(dir);
  },
  forgetGitCaches: (dir) => {
    invalidateStatusCache(dir);
    forgetGitWriteGeneration(dir);
  },
  removeDirectory: async (dir) => {
    const removed = await removeTree(dir);
    if (removed.isErr()) throw removed.error;
  },
  pathExists: existsSync,
  removeThreadCheckpoints,
  forgetThreadHead: async (projectPath, threadId) => {
    const forgotten = await forgetThreadHead(projectPath, threadId);
    if (forgotten.isErr()) throw forgotten.error;
  },
  removeThreadSecretFiles: (userId, threadId) => removeThreadSecretFiles(userId, threadId),
  now: Date.now,
  trackActivity: defaultTrackActivity,
  recordActivity: defaultRecordActivity,
};

/**
 * How long an orphan folder that could not be removed is left alone: the list
 * of worktrees is read often, and each read would try it again.
 */
const ORPHAN_RETRY_MS = 10 * 60_000;

/** Cleanups after which the thread itself is gone. */
const THREAD_GONE_REASONS: ReadonlySet<WorkspaceCleanupReason> = new Set([
  'thread-archived',
  'thread-deleted',
]);

function samePath(a: string, b: string): boolean {
  return normalize(resolve(a)).replace(/\/+$/, '') === normalize(resolve(b)).replace(/\/+$/, '');
}

/** The removal of orphan worktree folders, with its runs at work and its retries. */
function createOrphanPrune(
  deps: WorkspaceCleanupDeps,
  stopProcessesUnder: (dir: string, effects: ActivityEffect[]) => Promise<void>,
) {
  /** The removal of a project's orphan folders at work, by project path. */
  const orphanRuns = new Map<string, Promise<number>>();
  /** When an orphan folder that could not be removed may be tried again. */
  const orphanRetryAt = new Map<string, number>();

  async function removeOrphanFolders(
    request: Pick<WorkspaceCleanupRequest, 'userId' | 'projectId' | 'projectPath'>,
  ): Promise<number> {
    const stopped: ActivityEffect[] = [];
    const pruned = await deps.pruneOrphanWorktrees(request.projectPath, {
      skip: (dir) => (orphanRetryAt.get(dir) ?? 0) > deps.now(),
      beforeRemove: (dir) => stopProcessesUnder(dir, stopped),
      onFailure: (dir, error) => {
        orphanRetryAt.set(dir, deps.now() + ORPHAN_RETRY_MS);
        log.warn('Could not remove an orphan worktree folder', {
          namespace: 'workspace-cleanup',
          projectId: request.projectId,
          dir,
          retryInMs: ORPHAN_RETRY_MS,
          error: error.message,
        });
      },
    });
    if (pruned.isErr()) {
      log.warn('Failed to prune orphan worktrees', {
        namespace: 'workspace-cleanup',
        projectId: request.projectId,
        error: pruned.error.message,
      });
      return 0;
    }
    const removed = pruned.value;
    for (const dir of removed) orphanRetryAt.delete(dir);
    if (removed.length > 0) {
      // Not awaited: the report retries while disconnected.
      void deps.recordActivity(
        {
          kind: 'workspace.prune',
          userId: request.userId,
          projectId: request.projectId,
          title:
            removed.length === 1
              ? 'Removed 1 orphan worktree folder'
              : `Removed ${removed.length} orphan worktree folders`,
          input: {},
          origin: 'implicit',
        },
        {
          ok: true,
          effects: [
            ...stopped,
            ...removed.map((dir) => ({ effect: 'directory-removed' as const, target: dir })),
          ],
        },
      );
    }
    return removed.length;
  }

  /**
   * Drops git's records of worktrees that are gone, then removes the folders of
   * the project's worktree bases that git no longer registers. It resolves once
   * the records are right, so the worktrees can be listed: the folders, which
   * can take minutes, go on in the background, one run per project
   * (`finished`). Records `workspace.prune` only when it removed something.
   */
  async function pruneOrphans(
    request: Pick<WorkspaceCleanupRequest, 'userId' | 'projectId' | 'projectPath'>,
  ): Promise<{ finished: Promise<number> }> {
    await deps.pruneWorktreeRecords(request.projectPath);
    const running = orphanRuns.get(request.projectPath);
    if (running) return { finished: running };
    const finished = removeOrphanFolders(request)
      .catch((error) => {
        log.warn('Failed to prune orphan worktrees', {
          namespace: 'workspace-cleanup',
          projectId: request.projectId,
          error: messageOf(error),
        });
        return 0;
      })
      .finally(() => orphanRuns.delete(request.projectPath));
    orphanRuns.set(request.projectPath, finished);
    return { finished };
  }

  return pruneOrphans;
}

export function createWorkspaceCleanup(overrides: Partial<WorkspaceCleanupDeps> = {}) {
  const deps: WorkspaceCleanupDeps = { ...defaultDeps, ...overrides };

  /**
   * Refuses anything but a worktree of the project (never the main checkout).
   * A worktree inside the project's worktree base that git no longer lists and
   * whose folder is gone (pruned, removed from the settings screen) is already
   * removed: `gone`, and the branch step still runs.
   */
  async function validateTarget(
    projectPath: string,
    worktreePath: string,
  ): Promise<DomainError | 'gone' | null> {
    if (samePath(projectPath, worktreePath)) {
      return badRequest('Refusing to remove the project checkout');
    }
    const outside = deps.checkWorktreePathInProject(projectPath, worktreePath);
    if (outside) return outside;
    const registered = await deps.isRegisteredWorktreePath(projectPath, worktreePath);
    if (registered.isErr()) return registered.error;
    if (registered.value) return null;
    if (!deps.pathExists(worktreePath)) return 'gone';
    return badRequest(`${worktreePath} is not a worktree of this project`);
  }

  /** A thread's rewind checkpoints go with its workspace (track-pipeline-runs, D3). */
  /** A thread's secret files go with its workspace; the 24-hour sweep is the fallback. */
  async function dropThreadSecretFiles(userId: string, threadId?: string | null): Promise<void> {
    if (!threadId) return;
    await deps.removeThreadSecretFiles(userId, threadId).catch((error) =>
      log.warn('Failed to remove thread secret files', {
        namespace: 'workspace-cleanup',
        threadId,
        error: messageOf(error),
      }),
    );
  }

  async function dropThreadCheckpoints(request: WorkspaceCleanupRequest): Promise<void> {
    if (!request.threadId) return;
    await deps.removeThreadCheckpoints(request.projectPath, request.threadId).catch((error) =>
      log.warn('Failed to remove thread checkpoints', {
        namespace: 'workspace-cleanup',
        threadId: request.threadId,
        error: messageOf(error),
      }),
    );
  }

  /**
   * The thread's recorded branch head goes only when the thread itself goes
   * (archived, deleted): a worktree removed for a merged branch or a thread
   * moved to Done leaves a thread that may still need to tell its state.
   */
  async function dropThreadHead(request: WorkspaceCleanupRequest): Promise<void> {
    if (!request.threadId || !THREAD_GONE_REASONS.has(request.reason)) return;
    await deps.forgetThreadHead(request.projectPath, request.threadId).catch((error) =>
      log.warn('Failed to remove the thread head', {
        namespace: 'workspace-cleanup',
        threadId: request.threadId,
        error: messageOf(error),
      }),
    );
  }

  /** Stops what runs inside `dir`; each stopped thing becomes an effect. */
  async function stopProcessesUnder(dir: string, effects: ActivityEffect[]): Promise<void> {
    const commands = await deps.stopCommandsByCwd(dir).catch((error): string[] => {
      log.warn('Failed to stop commands before removal', {
        namespace: 'workspace-cleanup',
        dir,
        error: messageOf(error),
      });
      return [];
    });
    for (const command of commands) effects.push({ effect: 'command-stopped', target: command });
    for (const terminal of deps.killPtysUnderPath(dir)) {
      effects.push({ effect: 'terminal-closed', target: terminal });
    }
    // Last: a dev server the agent put in the background is in neither list,
    // and a file it holds open keeps the folder from being removed.
    const leftovers = await deps.stopLeftoverProcesses(dir).catch((error): string[] => {
      log.warn('Failed to stop leftover processes before removal', {
        namespace: 'workspace-cleanup',
        dir,
        error: messageOf(error),
      });
      return [];
    });
    for (const command of leftovers) effects.push({ effect: 'command-stopped', target: command });
    deps.forgetSymbolIndex(dir);
    deps.forgetGitCaches(dir);
    await deps.invalidateSearchIndex(dir);
  }

  /**
   * Removes a thread's worktree, and its branch when `deleteBranch`, as one
   * `workspace.cleanup` activity. Processes inside are stopped first. A failed
   * step ends the activity `failed` with the effects that did happen; the
   * branch step runs whatever happened to the worktree.
   */
  function cleanupWorkspace(
    request: WorkspaceCleanupRequest,
  ): ResultAsync<CleanupOutcome, DomainError> {
    const branch = request.branch && !request.branch.startsWith('-') ? request.branch : undefined;
    const run = deps.trackActivity(
      {
        kind: 'workspace.cleanup',
        userId: request.userId,
        projectId: request.projectId,
        threadId: request.threadId ?? null,
        title: `Clean up worktree ${basename(request.worktreePath)}`,
        input: {
          reason: request.reason,
          branch,
          deleteBranch: request.deleteBranch && !!branch,
        },
        origin: request.origin ?? (request.reason === 'manual' ? 'user' : 'implicit'),
      },
      async (activity): Promise<Result<CleanupOutcome, DomainError>> => {
        const effects: ActivityEffect[] = [];
        const note = (effect: ActivityEffect) => {
          effects.push(effect);
          activity.effect(effect.effect, effect.target);
        };

        const target = await validateTarget(request.projectPath, request.worktreePath);
        if (target !== null && target !== 'gone') return err(target);

        // The worktree step; an already-removed worktree has nothing to stop.
        let worktreeError: DomainError | null = null;
        if (target !== 'gone') {
          activity.step('Stopping processes');
          const stopped: ActivityEffect[] = [];
          await stopProcessesUnder(request.worktreePath, stopped);
          for (const effect of stopped) note(effect);

          activity.step('Removing worktree');
          const removed = await deps.removeWorktree(request.projectPath, request.worktreePath);
          if (removed.isErr()) worktreeError = removed.error;
          else note({ effect: 'worktree-removed', target: request.worktreePath });
        }

        // The branch step runs even when the worktree could not be removed (git
        // refuses a branch still checked out there, which is then reported).
        let branchError: DomainError | null = null;
        if (request.deleteBranch && branch) {
          activity.step('Deleting branch');
          const deleted = await deps.removeBranch(request.projectPath, branch);
          if (deleted.isErr()) branchError = deleted.error;
          else note({ effect: 'branch-deleted', target: branch });
        }
        await dropThreadCheckpoints(request);
        await dropThreadHead(request);
        await dropThreadSecretFiles(request.userId, request.threadId);
        const failure = worktreeError ?? branchError;
        return failure ? err(failure) : ok({ effects });
      },
    );
    return ResultAsync.fromPromise(run, (error) => internal(messageOf(error))).andThen(
      (result) => result,
    );
  }

  /**
   * What the deletion may go ahead with, from the branch as it is now: never
   * the default branch; locally, never a branch checked out somewhere, and an
   * unmerged one only when the user confirmed the count it loses. `null`: the
   * local branch is already gone.
   */
  async function checkBranchDeletion(
    request: BranchDeleteRequest,
  ): Promise<Result<{ unmergedCommits: number } | null, DomainError>> {
    const facts = await deps.branchRemovalFacts(request.projectPath, request.branch);
    if (facts.isErr()) return err(facts.error);
    const { defaultBranch, exists, checkedOutAt, unmergedCommits } = facts.value;
    if (defaultBranch === request.branch) {
      return err(badRequest(`Refusing to delete the default branch ${request.branch}`));
    }
    if (request.where === 'origin') return ok({ unmergedCommits: 0 });
    if (!exists) return ok(null);
    if (checkedOutAt) {
      return err(conflict(`${request.branch} is checked out at ${checkedOutAt}`));
    }
    if (unmergedCommits > 0 && request.confirmedUnmergedCommits !== unmergedCommits) {
      const base = defaultBranch ?? 'the default branch';
      return err(conflict(`${request.branch} has ${unmergedCommits} commit(s) not in ${base}`));
    }
    return ok({ unmergedCommits });
  }

  /**
   * Deletes one branch, locally or on origin, as one `branch.delete` activity
   * (a refused request records none). A branch checked out in a worktree goes
   * with that worktree, through {@link cleanupWorkspace}.
   */
  function deleteBranch(request: BranchDeleteRequest): ResultAsync<CleanupOutcome, DomainError> {
    const { branch, where } = request;
    const deletion = async (): Promise<Result<CleanupOutcome, DomainError>> => {
      const checked = await checkBranchDeletion(request);
      if (checked.isErr()) return err(checked.error);
      if (checked.value === null) return ok({ effects: [] });
      const { unmergedCommits } = checked.value;
      return deps.trackActivity(
        {
          kind: 'branch.delete',
          userId: request.userId,
          projectId: request.projectId,
          title: where === 'origin' ? `Delete ${branch} on origin` : `Delete branch ${branch}`,
          input: {
            branch,
            where,
            unmergedCommits: unmergedCommits > 0 ? unmergedCommits : undefined,
          },
          origin: 'user',
        },
        async (activity): Promise<Result<CleanupOutcome, DomainError>> => {
          const effect: ActivityEffect =
            where === 'origin'
              ? { effect: 'remote-branch-deleted', target: `origin/${branch}` }
              : { effect: 'branch-deleted', target: branch };
          activity.step(where === 'origin' ? 'Deleting branch on origin' : 'Deleting branch');
          const deleted =
            where === 'origin'
              ? await deps.deleteRemoteBranch(request.projectPath, branch, request.identity)
              : await deps.removeBranch(request.projectPath, branch);
          if (deleted.isErr()) return err(deleted.error);
          activity.effect(effect.effect, effect.target);
          return ok({ effects: [effect] });
        },
      );
    };
    return ResultAsync.fromPromise(deletion(), (error) => internal(messageOf(error))).andThen(
      (result) => result,
    );
  }

  const pruneOrphans = createOrphanPrune(deps, stopProcessesUnder);

  /**
   * Removes a scratch thread's directory (the caller derives it with
   * `scratchPathFor`, never from a request) after closing its terminals.
   */
  function removeScratchWorkspace(request: {
    userId: string;
    threadId: string;
    scratchPath: string;
    /** Why it is removed; a deleted thread unless the storage cleanup says otherwise. */
    reason?: Extract<WorkspaceCleanupReason, 'thread-deleted' | 'auto-cleanup'>;
  }): ResultAsync<CleanupOutcome, DomainError> {
    const run = deps.trackActivity(
      {
        kind: 'workspace.cleanup',
        userId: request.userId,
        threadId: request.threadId,
        title: 'Remove scratch directory',
        input: { reason: request.reason ?? 'thread-deleted', deleteBranch: false },
        origin: 'implicit',
      },
      async (activity): Promise<Result<CleanupOutcome, DomainError>> => {
        const effects: ActivityEffect[] = [];
        await stopProcessesUnder(request.scratchPath, effects);
        await dropThreadSecretFiles(request.userId, request.threadId);
        try {
          await deps.removeDirectory(request.scratchPath);
        } catch (error) {
          for (const effect of effects) activity.effect(effect.effect, effect.target);
          return err(internal(`Failed to remove ${request.scratchPath}: ${messageOf(error)}`));
        }
        effects.push({ effect: 'directory-removed', target: request.scratchPath });
        for (const effect of effects) activity.effect(effect.effect, effect.target);
        return ok({ effects });
      },
    );
    return ResultAsync.fromPromise(run, (error) => internal(messageOf(error))).andThen(
      (result) => result,
    );
  }

  return { cleanupWorkspace, deleteBranch, pruneOrphans, removeScratchWorkspace };
}

const workspaceCleanup = createWorkspaceCleanup();

export const cleanupWorkspace = workspaceCleanup.cleanupWorkspace;
export const deleteBranch = workspaceCleanup.deleteBranch;
export const pruneOrphans = workspaceCleanup.pruneOrphans;
export const removeScratchWorkspace = workspaceCleanup.removeScratchWorkspace;
