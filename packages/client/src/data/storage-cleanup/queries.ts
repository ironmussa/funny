import {
  storageCleanupApi,
  type ProjectWorktreeCleanup,
  type StorageCleanupState,
} from '@/lib/api/storage-cleanup';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The caller's storage cleanup (policy and last run) and a project's override.
 * Request-shaped, no realtime event: a scheduled run's report shows on the
 * next read.
 */

const stateKey = ['storage-cleanup'] as const;
const projectKey = (projectId: string) => ['storage-cleanup', 'project', projectId] as const;

export function storageCleanupQuery() {
  return {
    queryKey: stateKey,
    queryFn: (): Promise<StorageCleanupState> => unwrapResult(storageCleanupApi.get()),
    staleTime: 30_000,
  };
}

export function projectCleanupQuery(projectId: string) {
  return {
    queryKey: projectKey(projectId),
    queryFn: (): Promise<ProjectWorktreeCleanup> =>
      unwrapResult(storageCleanupApi.getProject(projectId)),
    staleTime: 30_000,
  };
}

/** Record the server's confirmed state. */
export function setStorageCleanupState(
  state: StorageCleanupState,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<StorageCleanupState>(stateKey, state);
}

export function setProjectCleanup(
  projectId: string,
  cleanup: ProjectWorktreeCleanup,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<ProjectWorktreeCleanup>(projectKey(projectId), cleanup);
}
