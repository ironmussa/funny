import { projectsApi } from '@/lib/api/projects';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * A project's branch listing (`GET /projects/:id/branches`) as one shared
 * `QueryClient` query per project. The sidebar's current-branch label and the
 * new-thread branch picker read the same entry, so they share one request.
 * Freshness replaces the former 10 s branch cooldown map; in-flight
 * de-duplication and the query signal replace its in-flight set and abort
 * controllers.
 */

export interface ProjectBranches {
  branches: string[];
  remoteBranches: string[];
  defaultBranch: string | null;
  currentBranch: string | null;
}

/** Branches change rarely (only on checkout/merge). */
const BRANCHES_STALE_MS = 10_000;

export function projectBranchesQuery(projectId: string) {
  return {
    queryKey: ['project-branches', projectId] as const,
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<ProjectBranches> =>
      unwrapResult(projectsApi.listBranches(projectId, signal)),
    staleTime: BRANCHES_STALE_MS,
  };
}

/**
 * The project's listing, fetched unless fresh (`force` ignores freshness).
 * Resolves to the cached entry, or `undefined` when the request failed or was
 * cancelled by `setProjectCurrentBranch`.
 */
export async function fetchProjectBranches(
  projectId: string,
  { force = false }: { force?: boolean } = {},
  layer: DataLayer = getDataLayer(),
): Promise<ProjectBranches | undefined> {
  const query = projectBranchesQuery(projectId);
  await layer.queryClient
    .fetchQuery(force ? { ...query, staleTime: 0 } : query)
    .catch(() => undefined);
  // Read back from the cache: a checkout that landed mid-flight cancelled the
  // request and wrote the authoritative branch there.
  return layer.queryClient.getQueryData<ProjectBranches>(query.queryKey);
}

/** A branch was made or removed, or another one is checked out: read the listing again. */
export async function branchesMayHaveChanged(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const { queryKey } = projectBranchesQuery(projectId);
  // No view has read it: the first one that does gets the new one.
  if (!layer.queryClient.getQueryState(queryKey)) return;
  // One being read now may lack the change.
  await layer.queryClient.cancelQueries({ queryKey, exact: true });
  await fetchProjectBranches(projectId, { force: true }, layer);
}

/** The project's checked-out branch from the cached listing, without fetching. */
export function readProjectCurrentBranch(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): string | undefined {
  const { queryKey } = projectBranchesQuery(projectId);
  return layer.queryClient.getQueryData<ProjectBranches>(queryKey)?.currentBranch ?? undefined;
}

/** The checked-out branch of the cached listing, with when it was read. */
export function readProjectHead(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): { branch: string; readAt: number } | undefined {
  const { queryKey } = projectBranchesQuery(projectId);
  const state = layer.queryClient.getQueryState<ProjectBranches>(queryKey);
  const branch = state?.data?.currentBranch;
  return state && branch ? { branch, readAt: state.dataUpdatedAt } : undefined;
}

/**
 * Record a branch the caller already knows (e.g. it just checked it out).
 * Cancels an in-flight listing, which read the pre-checkout branch, so it
 * cannot overwrite this value. With no listing cached yet, the branch is
 * recorded in an entry marked stale (`updatedAt: 0`): the label shows it at
 * once, and the next `fetchProjectBranches` still fetches the full listing.
 */
export function setProjectCurrentBranch(
  projectId: string,
  branch: string,
  layer: DataLayer = getDataLayer(),
): void {
  const { queryKey } = projectBranchesQuery(projectId);
  void layer.queryClient.cancelQueries({ queryKey });
  const cached = layer.queryClient.getQueryData<ProjectBranches>(queryKey);
  if (cached) {
    layer.queryClient.setQueryData<ProjectBranches>(queryKey, { ...cached, currentBranch: branch });
    return;
  }
  layer.queryClient.setQueryData<ProjectBranches>(
    queryKey,
    { branches: [], remoteBranches: [], defaultBranch: null, currentBranch: branch },
    { updatedAt: 0 },
  );
}
