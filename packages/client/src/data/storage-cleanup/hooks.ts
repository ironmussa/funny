import type { ProjectWorktreeCleanup, StorageCleanupState } from '@/lib/api/storage-cleanup';

import { useDataQuery } from '../hooks';
import { projectCleanupQuery, storageCleanupQuery } from './queries';

/** The caller's cleanup policy and last run; `undefined` while loading. */
export function useStorageCleanup(): StorageCleanupState | undefined {
  return useDataQuery(storageCleanupQuery()).data;
}

/** A project's "Automatic worktree cleanup"; `undefined` while loading. */
export function useProjectCleanup(projectId: string): ProjectWorktreeCleanup | undefined {
  return useDataQuery(projectCleanupQuery(projectId)).data;
}
