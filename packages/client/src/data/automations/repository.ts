import type { RepoAutomations } from '@funny/shared/contracts/automations';

import { automationsApi } from '@/lib/api/automations';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The automations a project's repository defines (openspec repo-automations).
 * Request-shaped: the server reads the default branch on its own, with no
 * realtime event. No write is optimistic, since the server decides who may
 * have one on and which check was approved.
 */

const REPO_AUTOMATIONS_KEY = ['repo-automations'] as const;
const keyOf = (projectId: string) => [...REPO_AUTOMATIONS_KEY, projectId] as const;

export function repoAutomationsQuery(projectId: string) {
  return {
    queryKey: keyOf(projectId),
    queryFn: (): Promise<RepoAutomations> => unwrapResult(automationsApi.repository(projectId)),
    staleTime: 15_000,
  };
}

/** Keep what the server just read, without asking again. */
export function keepRepoAutomations(layer: DataLayer, projectId: string, found: RepoAutomations) {
  layer.queryClient.setQueryData(keyOf(projectId), found);
}

/** Ask again for what is on, after a write to an automation the repository defines. */
export function refreshRepoAutomations(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: REPO_AUTOMATIONS_KEY });
}
