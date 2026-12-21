/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: WorkspaceCleanup
 *
 * The runner half of the storage cleanup (openspec `storage-cleanup`). The
 * server plans from its rows (inactive, settled, active sessions, shared
 * worktrees); this module checks each candidate on the checkout in the same
 * request that removes it, so nothing is removed on a stale reading:
 *
 * - a worktree with local changes the protection mode covers is kept;
 * - `merged-pr` holds when the branch is in the default branch, or its pull
 *   request is MERGED (squash and rebase merges leave no ancestry);
 * - `no-commits` holds when the branch has no commit beyond the default branch.
 *
 * The branch is deleted only with a confirmed `merged-pr` or `no-commits`; a
 * worktree removed for inactivity or settlement keeps its branch, so its
 * commits stay. Removal goes through `cleanupWorkspace`. Orphan folders are
 * listed, never removed.
 */
import { existsSync, type Dirent } from 'fs';
import { readdir } from 'fs/promises';
import { join } from 'path';

import {
  checkWorktreePathInProject,
  compareBranchWithDefault,
  getDefaultBranch,
  listOrphanWorktrees,
  protectedLocalChanges,
} from '@funny/core/git';
import type { WorkspaceCleanupReason } from '@funny/shared/activities';
import type {
  AutoCleanupResult,
  CleanupTrigger,
  KeepLocalChangesMode,
  KeepReason,
} from '@funny/shared/worktree-cleanup';

import { log } from '../lib/logger.js';
import { isTurnOpen } from './agent-runner-control.js';
import { getPRInfoCached } from './pr-info-cache.js';
import { isPreparingTurn } from './thread-service/rewind-claims.js';
import { cleanupWorkspace, removeScratchWorkspace } from './workspace-cleanup.js';
import { reserveForRemoval } from './worktree-reservations.js';

export interface AutoCleanupCandidate {
  threadId: string | null;
  worktreePath: string;
  branch: string | null;
  triggers: CleanupTrigger[];
  conditional: CleanupTrigger[];
  keepLocalChanges: KeepLocalChangesMode;
  deleteBranch?: boolean;
}

export interface AutoCleanupDeps {
  pathExists: (path: string) => boolean;
  checkWorktreePathInProject: typeof checkWorktreePathInProject;
  protectedLocalChanges: typeof protectedLocalChanges;
  compareBranchWithDefault: typeof compareBranchWithDefault;
  getDefaultBranch: typeof getDefaultBranch;
  listOrphanWorktrees: typeof listOrphanWorktrees;
  prState: (
    projectPath: string,
    branch: string,
    ghEnv?: Record<string, string>,
  ) => Promise<string | null>;
  cleanupWorkspace: typeof cleanupWorkspace;
  /**
   * Reserve the thread's worktree for its removal, held until the removal
   * ended; null while a turn of its agent is open or preparing (in use).
   */
  reserveRemoval: (threadId: string) => (() => void) | null;
}

const defaultDeps: AutoCleanupDeps = {
  pathExists: existsSync,
  checkWorktreePathInProject,
  protectedLocalChanges,
  compareBranchWithDefault,
  getDefaultBranch,
  listOrphanWorktrees,
  prState: async (projectPath, branch, ghEnv) =>
    (await getPRInfoCached(projectPath, branch, ghEnv))?.prState ?? null,
  cleanupWorkspace,
  reserveRemoval: (threadId) =>
    reserveForRemoval(threadId, isTurnOpen(threadId) || isPreparingTurn(threadId)),
};

export interface AutoCleanupInput {
  userId: string;
  projectId: string;
  projectPath: string;
  candidates: AutoCleanupCandidate[];
  listOrphans: boolean;
  ghEnv?: Record<string, string>;
}

/** Triggers for which the member's thread action asks for the branch too (`deleteBranch`). */
const THREAD_ACTION_TRIGGERS: ReadonlySet<CleanupTrigger> = new Set([
  'thread-deleted',
  'thread-archived',
  'thread-done',
]);

/** The activity's reason: the thread action that asked, else the storage cleanup. */
function cleanupReason(triggers: CleanupTrigger[]): WorkspaceCleanupReason {
  if (triggers.includes('thread-archived')) return 'thread-archived';
  if (triggers.includes('thread-done')) return 'thread-done';
  return 'auto-cleanup';
}

type Verdict =
  | { remove: true; triggers: CleanupTrigger[]; deleteBranch: boolean }
  | { remove: false; reason: KeepReason; detail?: string };

export function createAutoCleanup(overrides: Partial<AutoCleanupDeps> = {}) {
  const deps: AutoCleanupDeps = { ...defaultDeps, ...overrides };

  /** Keeps a worktree with local changes the member wants kept; null lets it go on. */
  async function localChangesVerdict(candidate: AutoCleanupCandidate): Promise<Verdict | null> {
    if (!deps.pathExists(candidate.worktreePath)) return null;
    const changes = await deps.protectedLocalChanges(
      candidate.worktreePath,
      candidate.keepLocalChanges,
    );
    if (changes.isErr()) return { remove: false, reason: 'failed', detail: changes.error.message };
    if (changes.value === 0) return null;
    return {
      remove: false,
      reason: 'local-changes',
      detail: changes.value === 1 ? '1 local change' : `${changes.value} local changes`,
    };
  }

  /** Whether the branch merged, by ancestry or, for a squash or rebase merge, by its pull request. */
  async function isMerged(
    input: AutoCleanupInput,
    branch: string,
    mergedByAncestry: boolean | undefined,
  ): Promise<boolean> {
    // A merge commit or fast-forward leaves the tip in the default
    // branch; a squash or rebase merge only shows on the pull request.
    if (mergedByAncestry === true) return true;
    return (await deps.prState(input.projectPath, branch, input.ghEnv)) === 'MERGED';
  }

  /** The conditional triggers the comparison with the default branch confirms. */
  async function conditionsHeld(
    input: AutoCleanupInput,
    candidate: AutoCleanupCandidate,
    branch: string,
    vs: { commitsAhead?: number; mergedByAncestry?: boolean } | null | undefined,
  ): Promise<CleanupTrigger[]> {
    const held: CleanupTrigger[] = [];
    if (candidate.conditional.includes('no-commits') && vs?.commitsAhead === 0) {
      held.push('no-commits');
    }
    if (
      candidate.conditional.includes('merged-pr') &&
      (await isMerged(input, branch, vs?.mergedByAncestry))
    ) {
      held.push('merged-pr');
    }
    return held;
  }

  /**
   * The conditional triggers that hold on the checkout (each one deletes the
   * branch too), or why they could not be checked.
   */
  async function heldConditions(
    input: AutoCleanupInput,
    candidate: AutoCleanupCandidate,
    defaultBranch: string | null,
  ): Promise<{ held: CleanupTrigger[] } | { error: string }> {
    const branch = candidate.branch;
    if (!branch || !defaultBranch || candidate.conditional.length === 0) return { held: [] };
    const compared = await deps.compareBranchWithDefault(input.projectPath, branch, defaultBranch);
    if (compared.isErr()) return { error: compared.error.message };
    return { held: await conditionsHeld(input, candidate, branch, compared.value) };
  }

  async function judge(
    input: AutoCleanupInput,
    candidate: AutoCleanupCandidate,
    defaultBranch: string | null,
  ): Promise<Verdict> {
    if (deps.checkWorktreePathInProject(input.projectPath, candidate.worktreePath)) {
      return { remove: false, reason: 'not-a-worktree' };
    }
    const kept = await localChangesVerdict(candidate);
    if (kept) return kept;

    const triggers = [...candidate.triggers];
    // A branch goes only when its work is in the default branch, or when the
    // member's thread action (delete, archive, Done) asked for it.
    let deleteBranch =
      candidate.triggers.some((t) => THREAD_ACTION_TRIGGERS.has(t)) && !!candidate.deleteBranch;
    const conditions = await heldConditions(input, candidate, defaultBranch);
    if ('error' in conditions) {
      if (triggers.length === 0)
        return { remove: false, reason: 'failed', detail: conditions.error };
    } else if (conditions.held.length > 0) {
      triggers.push(...conditions.held);
      deleteBranch = true;
    }

    if (triggers.length === 0) {
      return {
        remove: false,
        reason: candidate.conditional.includes('merged-pr') ? 'not-merged' : 'has-commits',
      };
    }
    return { remove: true, triggers, deleteBranch };
  }

  /**
   * `judge`, then the thread's reservation, taken last after the slow checks
   * and held through the removal: an agent started meanwhile (a follow-up
   * after Done) works in this worktree, so it is kept, and none can start
   * until the removal ended.
   */
  async function judgeNow(
    input: AutoCleanupInput,
    candidate: AutoCleanupCandidate,
    defaultBranch: string | null,
  ): Promise<{ verdict: Verdict; release: () => void }> {
    const verdict = await judge(input, candidate, defaultBranch);
    if (!verdict.remove || !candidate.threadId) return { verdict, release: () => {} };
    const release = deps.reserveRemoval(candidate.threadId);
    if (release) return { verdict, release };
    return { verdict: { remove: false, reason: 'agent-running' }, release: () => {} };
  }

  /** Keep the candidate with its verdict's reason, or remove it and note the outcome. */
  async function settleCandidate(
    input: AutoCleanupInput,
    candidate: AutoCleanupCandidate,
    verdict: Verdict,
    result: AutoCleanupResult,
  ): Promise<void> {
    if (!verdict.remove) {
      const kept: AutoCleanupResult['kept'][number] = {
        path: candidate.worktreePath,
        threadId: candidate.threadId,
        reason: verdict.reason,
      };
      if (verdict.detail) kept.detail = verdict.detail;
      result.kept.push(kept);
      return;
    }
    const cleaned = await deps.cleanupWorkspace({
      userId: input.userId,
      projectId: input.projectId,
      projectPath: input.projectPath,
      threadId: candidate.threadId,
      worktreePath: candidate.worktreePath,
      branch: candidate.branch,
      deleteBranch: verdict.deleteBranch,
      reason: cleanupReason(candidate.triggers),
      origin: 'implicit',
    });
    if (cleaned.isErr()) {
      result.kept.push({
        path: candidate.worktreePath,
        threadId: candidate.threadId,
        reason: 'failed',
        detail: cleaned.error.message,
      });
      return;
    }
    result.removed.push({
      path: candidate.worktreePath,
      threadId: candidate.threadId,
      triggers: verdict.triggers,
      branchDeleted: verdict.deleteBranch && !!candidate.branch,
    });
  }

  async function run(input: AutoCleanupInput): Promise<AutoCleanupResult> {
    const result: AutoCleanupResult = { removed: [], kept: [], orphaned: [] };
    const needsDefault = input.candidates.some((c) => c.conditional.length > 0);
    const defaultBranch = needsDefault
      ? (await deps.getDefaultBranch(input.projectPath)).unwrapOr(null)
      : null;

    // One at a time: each removal stops processes and runs git on the project.
    for (const candidate of input.candidates) {
      const { verdict, release } = await judgeNow(input, candidate, defaultBranch);
      try {
        await settleCandidate(input, candidate, verdict, result);
      } finally {
        release();
      }
    }

    if (input.listOrphans) {
      const orphans = await deps.listOrphanWorktrees(input.projectPath);
      if (orphans.isOk()) result.orphaned = orphans.value;
    }

    log.info('Storage cleanup checked worktrees', {
      namespace: 'auto-cleanup',
      projectId: input.projectId,
      removed: result.removed.length,
      kept: result.kept.length,
      orphaned: result.orphaned.length,
    });
    return result;
  }

  return { run };
}

export const runAutoCleanup = createAutoCleanup().run;

// ── Scratch folders ──────────────────────────────────────────────

/** Folders not searched for a nested repository. */
const SKIP_DIRS = new Set(['node_modules']);
const GIT_SEARCH_DEPTH = 4;

/** Whether a scratch folder holds a Git repository (its own, or one cloned into it). */
export async function containsGitRepo(root: string, depth = GIT_SEARCH_DEPTH): Promise<boolean> {
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return false;
  }
  if (entries.some((e) => e.name === '.git')) return true;
  if (depth <= 0) return false;
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    if (await containsGitRepo(join(root, entry.name), depth - 1)) return true;
  }
  return false;
}

export interface ScratchCleanupDeps {
  getThread: (id: string) => Promise<{ userId: string; isScratch?: boolean | null } | undefined>;
  isScratchThread: (thread: { isScratch?: boolean | null }) => boolean;
  scratchPathFor: (userId: string, threadId: string) => string;
  pathExists: (path: string) => boolean;
  containsGitRepo: (path: string) => Promise<boolean>;
  removeScratchWorkspace: typeof removeScratchWorkspace;
}

export function createScratchCleanup(deps: ScratchCleanupDeps) {
  return async function run(input: {
    userId: string;
    candidates: Array<{ threadId: string; triggers: CleanupTrigger[] }>;
  }): Promise<AutoCleanupResult> {
    const result: AutoCleanupResult = { removed: [], kept: [], orphaned: [] };
    for (const candidate of input.candidates) {
      // The folder comes from the caller's signed identity, never the request.
      const path = deps.scratchPathFor(input.userId, candidate.threadId);
      const thread = await deps.getThread(candidate.threadId);
      if (thread && (thread.userId !== input.userId || !deps.isScratchThread(thread))) {
        result.kept.push({ path, threadId: candidate.threadId, reason: 'not-a-worktree' });
        continue;
      }
      if (!deps.pathExists(path)) continue;
      if (await deps.containsGitRepo(path)) {
        result.kept.push({ path, threadId: candidate.threadId, reason: 'contains-git-repo' });
        continue;
      }
      const removed = await deps.removeScratchWorkspace({
        userId: input.userId,
        threadId: candidate.threadId,
        scratchPath: path,
        reason: 'auto-cleanup',
      });
      if (removed.isErr()) {
        result.kept.push({
          path,
          threadId: candidate.threadId,
          reason: 'failed',
          detail: removed.error.message,
        });
        continue;
      }
      result.removed.push({
        path,
        threadId: candidate.threadId,
        triggers: candidate.triggers,
        branchDeleted: false,
      });
    }
    log.info('Storage cleanup checked scratch folders', {
      namespace: 'auto-cleanup',
      removed: result.removed.length,
      kept: result.kept.length,
    });
    return result;
  };
}
