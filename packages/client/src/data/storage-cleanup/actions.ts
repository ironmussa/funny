import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import {
  storageCleanupApi,
  type CleanupReport,
  type ProjectWorktreeCleanup,
  type StorageCleanupState,
  type WorktreeCleanupPolicy,
} from '@/lib/api/storage-cleanup';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { setProjectCleanup, setStorageCleanupState, storageCleanupQuery } from './queries';

/** Save the policy. Not optimistic: the page shows the server's confirmed policy. */
export function saveCleanupPolicy(
  policy: WorktreeCleanupPolicy,
  layer: DataLayer = getDataLayer(),
): ResultAsync<StorageCleanupState, DomainError> {
  return storageCleanupApi.save(policy).map((state) => {
    setStorageCleanupState(state, layer);
    return state;
  });
}

/** "Delete now": run the rules and keep the report as the last run. */
export function runCleanupNow(
  layer: DataLayer = getDataLayer(),
): ResultAsync<CleanupReport, DomainError> {
  return storageCleanupApi.runNow().map((report) => {
    const current = layer.disposed
      ? undefined
      : layer.queryClient.getQueryData<StorageCleanupState>(storageCleanupQuery().queryKey);
    if (current) setStorageCleanupState({ ...current, lastReport: report }, layer);
    return report;
  });
}

export function saveProjectCleanup(
  projectId: string,
  cleanup: ProjectWorktreeCleanup,
  layer: DataLayer = getDataLayer(),
): ResultAsync<ProjectWorktreeCleanup, DomainError> {
  return storageCleanupApi.saveProject(projectId, cleanup).map((saved) => {
    setProjectCleanup(projectId, saved, layer);
    return saved;
  });
}
