import { gitApi } from '@/lib/api/git';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/** A project's remote changes rarely (publishing the repo, editing the origin). */
const REMOTE_STALE_MS = 5 * 60_000;

/**
 * The project's origin remote (`GET /git/project/:id/remote-url`) as one
 * shared query per project: the commit graph and every issue chip of the
 * project read the same entry, so they share one request.
 *
 * The query signal is not used on purpose: a query that reads it is cancelled
 * when its last reader unmounts, so a graph row that came and went while the
 * page loaded sent the request again.
 */
export function projectRemoteUrlQuery(projectId: string) {
  return {
    queryKey: ['project-remote-url', projectId] as const,
    queryFn: async (): Promise<string | null> =>
      (await unwrapResult(gitApi.projectGetRemoteUrl(projectId))).remoteUrl,
    staleTime: REMOTE_STALE_MS,
  };
}

/** The project got a remote (it was published): its readers ask again. */
export function invalidateProjectRemoteUrl(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  return layer.queryClient.invalidateQueries({
    queryKey: projectRemoteUrlQuery(projectId).queryKey,
  });
}
