/**
 * Storage cleanup (openspec storage-cleanup), over tRPC: the caller's policy
 * (Settings → Worktrees → Cleanup), "Delete now", and a project's
 * "Automatic worktree cleanup" override.
 */
import type {
  ProjectWorktreeCleanup,
  WorktreeCleanupPolicy,
} from '@funny/shared/contracts/storage-cleanup';

import { trpc, trpcCall } from './_trpc';

export type {
  CleanupReport,
  KeepLocalChangesMode,
  ProjectWorktreeCleanup,
  StorageCleanupState,
  WorktreeCleanupPolicy,
  WorktreeCleanupRules,
} from '@funny/shared/contracts/storage-cleanup';

const procedures = trpc.storageCleanup;

export const storageCleanupApi = {
  get: () => trpcCall(() => procedures.get.query()),
  save: (policy: WorktreeCleanupPolicy) => trpcCall(() => procedures.save.mutate(policy)),
  runNow: () => trpcCall(() => procedures.runNow.mutate()),
  getProject: (projectId: string) => trpcCall(() => procedures.getProject.query({ projectId })),
  saveProject: (projectId: string, cleanup: ProjectWorktreeCleanup) =>
    trpcCall(() => procedures.saveProject.mutate({ projectId, cleanup })),
};
