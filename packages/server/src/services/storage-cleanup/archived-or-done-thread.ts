/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RunnerAccess, StorageCleanupStore, ServerActivities
 *
 * "Remove the worktree when a thread is archived" and "… moves to Done"
 * (`removeOnArchive` / `removeOnDone`, openspec `storage-cleanup`). The
 * removal goes through the same safe path as a deleted thread's: the
 * setting and the project's override must allow it, no other thread may name
 * the worktree, a factory run's worktree is the factory's, and the runner
 * keeps a worktree with the local changes `keepLocalChanges` protects. A kept
 * worktree is recorded as an activity on the thread.
 *
 * It runs in the background after the answer, so it re-reads the thread
 * first: a thread moved back out of Archived or Done, started again, or whose
 * worktree changed keeps its worktree.
 */
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  ACTIVE_THREAD_STATUSES,
  autoCleanupResult,
  type AutoCleanupRequest,
  effectiveProjectRules,
  type ProjectWorktreeCleanup,
  type WorktreeCleanupPolicy,
} from '@funny/shared/worktree-cleanup';

import { log } from '../../lib/logger.js';
import { recordServerActivity } from '../activities/server-activities.js';
import type { BrowserEventSink } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { clearThreadWorkspace, type ThreadWorkspace } from '../thread-workspace-cleanup.js';
import { runnerPost } from './run.js';
import * as store from './store.js';

/** What moved the thread: an archive, or a move to the Done stage. */
export type ThreadPutAway = 'archived' | 'done';

export type PutAwayWorktreeOutcome =
  | 'moved-back'
  | 'setting-off'
  | 'project-off'
  | 'shared'
  | 'managed'
  | 'removed'
  | 'kept'
  | 'failed';

/** The thread's row as the cleanup re-reads it. */
export interface PutAwayThreadRow {
  archived: boolean;
  stage: string | null;
  status: string;
  worktreePath: string | null;
  /** A running background job or a pending watcher: the worktree is in use. */
  busy: boolean;
}

export interface PutAwayDeps {
  readThread: (threadId: string) => Promise<PutAwayThreadRow | null>;
  threadsUsingWorktree: (path: string) => Promise<string[]>;
  isFactoryThread: (threadId: string) => Promise<boolean>;
  getPolicy: (userId: string) => Promise<WorktreeCleanupPolicy>;
  getProjectOverride: (projectId: string) => Promise<ProjectWorktreeCleanup>;
  post: ReturnType<typeof runnerPost>;
  /** The removal succeeded: the row stops naming the worktree (and the branch when deleted). */
  forget: (userId: string, threadId: string, branchDeleted: boolean) => Promise<void>;
  /** The worktree was not removed: recorded on the thread, the row unchanged. */
  recordKept: (
    userId: string,
    workspace: ThreadWorkspace,
    event: ThreadPutAway,
    why: string,
  ) => Promise<void>;
}

const SETTING: Record<ThreadPutAway, keyof WorktreeCleanupPolicy> = {
  archived: 'removeOnArchive',
  done: 'removeOnDone',
};

/** Whether the row is still where the move put it, idle, on the same worktree. */
function stillPutAway(
  row: PutAwayThreadRow | null,
  event: ThreadPutAway,
  workspace: ThreadWorkspace,
): boolean {
  if (!row || row.worktreePath !== workspace.worktreePath) return false;
  if (ACTIVE_THREAD_STATUSES.has(row.status) || row.busy) return false;
  return event === 'archived' ? row.archived : row.stage === 'done' && !row.archived;
}

export function createPutAwayCleanup(deps: PutAwayDeps) {
  /** The runner's answer for the one candidate. */
  async function askRunner(
    userId: string,
    workspace: ThreadWorkspace,
    event: ThreadPutAway,
    body: AutoCleanupRequest,
  ): Promise<PutAwayWorktreeOutcome> {
    const sent = await deps.post(
      userId,
      '/api/worktrees/auto-cleanup',
      { projectId: workspace.projectId },
      body,
    );
    const parsed = sent.ok
      ? parseStoredJson(autoCleanupResult, sent.body ?? '', 'runner cleanup answer')
      : null;
    if (!parsed?.ok) {
      const error = sent.ok ? 'the runner sent an unreadable answer' : sent.error;
      log.warn('Thread worktree cleanup could not reach the runner', {
        namespace: 'storage-cleanup',
        threadId: workspace.id,
        error,
      });
      await deps.recordKept(userId, workspace, event, error);
      return 'failed';
    }
    const removed = parsed.value.removed.find((r) => r.path === workspace.worktreePath);
    if (removed) {
      await deps.forget(userId, workspace.id, removed.branchDeleted);
      return 'removed';
    }
    const kept = parsed.value.kept.find((k) => k.path === workspace.worktreePath);
    const why = kept ? [kept.reason, kept.detail].filter(Boolean).join(': ') : 'not removed';
    await deps.recordKept(userId, workspace, event, why);
    return 'kept';
  }

  return async function cleanUpPutAwayThread(input: {
    userId: string;
    workspace: ThreadWorkspace;
    event: ThreadPutAway;
    /** Delete the branch only when it is merged or has no commits (an agent moved the thread). */
    keepUnmergedBranch?: boolean;
  }): Promise<PutAwayWorktreeOutcome> {
    const { userId, workspace, event, keepUnmergedBranch = false } = input;
    if (!stillPutAway(await deps.readThread(workspace.id), event, workspace)) return 'moved-back';
    const policy = await deps.getPolicy(userId);
    if (!policy[SETTING[event]]) return 'setting-off';
    const override = await deps.getProjectOverride(workspace.projectId);
    if (override.mode === 'off') return 'project-off';
    const users = await deps.threadsUsingWorktree(workspace.worktreePath);
    if (users.some((id) => id !== workspace.id)) return 'shared';
    if (await deps.isFactoryThread(workspace.id)) return 'managed';
    // A project's custom rules choose what counts as local changes there.
    const rules = effectiveProjectRules(policy, override, { manual: true }) ?? policy;
    // Checked again right before the runner is asked: the reads above take time.
    if (!stillPutAway(await deps.readThread(workspace.id), event, workspace)) return 'moved-back';
    return askRunner(userId, workspace, event, {
      projectId: workspace.projectId,
      candidates: [
        {
          threadId: workspace.id,
          worktreePath: workspace.worktreePath,
          branch: workspace.branch,
          triggers: [event === 'archived' ? 'thread-archived' : 'thread-done'],
          conditional: keepUnmergedBranch ? ['no-commits', 'merged-pr'] : [],
          keepLocalChanges: rules.keepLocalChanges,
          deleteBranch: !!workspace.branch && !keepUnmergedBranch,
        },
      ],
    });
  };
}

function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path;
}

export function livePutAwayCleanup(
  ports: RunnerPorts,
  browserEvents?: Pick<BrowserEventSink, 'toUser'>,
) {
  return createPutAwayCleanup({
    readThread: store.readPutAwayThread,
    threadsUsingWorktree: store.threadsUsingWorktree,
    isFactoryThread: store.isFactoryThread,
    getPolicy: store.getPolicy,
    getProjectOverride: store.getProjectOverride,
    post: runnerPost(ports),
    async forget(userId, threadId, branchDeleted) {
      if (branchDeleted) await clearThreadWorkspace(threadId);
      else await store.forgetWorktreePath(threadId);
      const data = branchDeleted ? { worktreePath: null, branch: null } : { worktreePath: null };
      browserEvents?.toUser(userId, { type: 'thread:updated', threadId, data });
    },
    async recordKept(userId, workspace, event, why) {
      await recordServerActivity(
        {
          kind: 'workspace.cleanup',
          userId,
          projectId: workspace.projectId,
          threadId: workspace.id,
          title: `Clean up worktree ${basename(workspace.worktreePath)}`,
          input: {
            reason: event === 'archived' ? 'thread-archived' : 'thread-done',
            branch: workspace.branch || undefined,
            deleteBranch: !!workspace.branch,
          },
          origin: 'implicit',
        },
        {
          ok: false,
          error: `The worktree was kept at ${workspace.worktreePath} (${why}).`,
        },
      );
    },
  });
}
