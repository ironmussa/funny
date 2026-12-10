/**
 * HTTP contract of the storage cleanup (openspec `storage-cleanup`): the
 * `storageCleanup` tRPC group's inputs and answers. The policy schemas live in
 * `@funny/shared/worktree-cleanup` with the planner; they are re-exported here
 * for `@funny/api`, which may import only contracts.
 */
import { z } from 'zod';

import {
  type CleanupReport,
  ProjectWorktreeCleanup,
  WorktreeCleanupPolicy,
} from '../worktree-cleanup.js';

export {
  CleanupReport,
  DEFAULT_WORKTREE_CLEANUP_POLICY,
  KEEP_LOCAL_CHANGES_MODES,
  type KeepLocalChangesMode,
  ProjectWorktreeCleanup,
  WorktreeCleanupPolicy,
  WorktreeCleanupRules,
} from '../worktree-cleanup.js';

export const saveCleanupPolicyInput = WorktreeCleanupPolicy;
export type SaveCleanupPolicyInput = z.input<typeof saveCleanupPolicyInput>;

export const projectCleanupInput = z.object({ projectId: z.string().min(1) });

export const saveProjectCleanupInput = z.object({
  projectId: z.string().min(1),
  cleanup: ProjectWorktreeCleanup,
});
export type SaveProjectCleanupInput = z.input<typeof saveProjectCleanupInput>;

/** Settings → Worktrees → Cleanup: the policy and the last run. */
export interface StorageCleanupState {
  policy: WorktreeCleanupPolicy;
  lastReport: CleanupReport | null;
}
