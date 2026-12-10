/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RunnerAccess, StorageCleanupStore, ThreadWorkspaceCleanup
 *
 * "Delete worktrees with deleted threads" (openspec `storage-cleanup`). When a
 * worktree thread is deleted, its worktree goes only when it is safe: no
 * other thread names it, the setting is on, and the runner finds no local
 * changes the protection mode covers. Asking to delete the branch with the
 * thread is the member's explicit choice: both go, as before.
 */
import {
  effectiveProjectRules,
  type AutoCleanupRequest,
  type ProjectWorktreeCleanup,
  type WorktreeCleanupPolicy,
} from '@funny/shared/worktree-cleanup';

import { log } from '../../lib/logger.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import {
  requestThreadWorkspaceCleanup,
  type ThreadWorkspace,
} from '../thread-workspace-cleanup.js';
import { runnerPost } from './run.js';
import * as store from './store.js';

export type DeletedThreadWorktreeOutcome =
  | 'removed-on-request'
  | 'shared'
  | 'setting-off'
  | 'project-off'
  | 'sent'
  | 'failed';

export interface DeletedThreadDeps {
  threadsUsingWorktree: (path: string) => Promise<string[]>;
  getPolicy: (userId: string) => Promise<WorktreeCleanupPolicy>;
  getProjectOverride: (projectId: string) => Promise<ProjectWorktreeCleanup>;
  forceRemove: (userId: string, workspace: ThreadWorkspace) => Promise<boolean>;
  post: ReturnType<typeof runnerPost>;
}

export function createDeletedThreadCleanup(deps: DeletedThreadDeps) {
  /** Call after the thread row is gone. */
  return async function cleanUpDeletedThreadWorktree(input: {
    userId: string;
    workspace: ThreadWorkspace;
    deleteBranch: boolean;
  }): Promise<DeletedThreadWorktreeOutcome> {
    const { userId, workspace } = input;
    if ((await deps.threadsUsingWorktree(workspace.worktreePath)).length > 0) return 'shared';
    if (input.deleteBranch) {
      return (await deps.forceRemove(userId, workspace)) ? 'removed-on-request' : 'failed';
    }
    const policy = await deps.getPolicy(userId);
    if (!policy.deleteWithThreads) return 'setting-off';
    const override = await deps.getProjectOverride(workspace.projectId);
    if (override.mode === 'off') return 'project-off';
    // A project's custom rules choose what counts as local changes there.
    const rules = effectiveProjectRules(policy, override, { manual: true }) ?? policy;
    const body: AutoCleanupRequest = {
      projectId: workspace.projectId,
      candidates: [
        {
          threadId: workspace.id,
          worktreePath: workspace.worktreePath,
          branch: workspace.branch,
          triggers: ['thread-deleted'],
          conditional: [],
          keepLocalChanges: rules.keepLocalChanges,
        },
      ],
    };
    const sent = await deps.post(
      userId,
      '/api/worktrees/auto-cleanup',
      { projectId: workspace.projectId },
      body,
    );
    if (!sent.ok) {
      log.warn('Deleted thread worktree cleanup could not reach the runner', {
        namespace: 'storage-cleanup',
        threadId: workspace.id,
        error: sent.error,
      });
      return 'failed';
    }
    return 'sent';
  };
}

export function liveDeletedThreadCleanup(ports: RunnerPorts) {
  return createDeletedThreadCleanup({
    threadsUsingWorktree: store.threadsUsingWorktree,
    getPolicy: store.getPolicy,
    getProjectOverride: store.getProjectOverride,
    async forceRemove(userId, workspace) {
      const removed = await requestThreadWorkspaceCleanup(ports, {
        userId,
        thread: workspace,
        deleteBranch: true,
        reason: 'thread-deleted',
      });
      return removed.isOk();
    },
    post: runnerPost(ports),
  });
}
