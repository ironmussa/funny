import { gitApi } from '@/lib/api/git';

import type { DataLayer } from '../data-layer';
import { unwrapResult, type QueryStatusView } from '../query-client';
import { getDataLayer } from '../runtime';

/** A project's remote changes rarely (publishing the repo, editing the origin). */
const REMOTE_STALE_MS = 5 * 60_000;
/** Without one it is asked for sooner: it may have been added in a terminal. */
const NO_REMOTE_STALE_MS = 10_000;

/**
 * The project's origin remote (`GET /git/project/:id/remote-url`) as one
 * shared query per project: the commit graph, every issue chip, the GitHub
 * tools and the publish button read the same entry, so they share one request.
 *
 * The query signal is not used on purpose: a query that reads it is cancelled
 * when its last reader unmounts, so a graph row that came and went while the
 * page loaded sent the request again.
 */
export function projectRemoteUrlQuery(projectId: string) {
  return {
    queryKey: ['git', 'remote-url', projectId] as const,
    queryFn: async (): Promise<string | null> =>
      (await unwrapResult(gitApi.projectGetRemoteUrl(projectId))).remoteUrl,
    staleTime: ({ state }: QueryStatusView) => (state.data ? REMOTE_STALE_MS : NO_REMOTE_STALE_MS),
    // Don't re-fire a failed lookup on every newly mounted chip; reconnects
    // and explicit invalidations still retry.
    retryOnMount: false,
  };
}

/** The project got a remote (it was published): its readers ask again. */
export function projectRemoteMayHaveChanged(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  return layer.queryClient.invalidateQueries({
    queryKey: projectRemoteUrlQuery(projectId).queryKey,
  });
}

/** The GitHub organizations the project can be published to. */
export function publishOrgsQuery(projectId: string) {
  return {
    queryKey: ['git', 'publish-orgs', projectId] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<string[]> =>
      (await unwrapResult(gitApi.projectGetGhOrgs(projectId, signal))).orgs,
  };
}
