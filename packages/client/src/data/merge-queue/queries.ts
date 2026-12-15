import type { MergeQueueView } from '@funny/shared';

import { githubApi } from '@/lib/api/github';

import type { DataLayer } from '../data-layer';
import { trackRateLimit } from '../pull-requests/queries';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The GitHub merge queue of a branch of the project's repository, for the
 * workbench's Merge queue tool. It shares the PR queries' rate-limit flag, so
 * a 403 / 429 pauses its polling with the other GitHub tools.
 */

const QUEUE_STALE_MS = 15_000;

const mergeQueueKey = (projectId: string) => ['merge-queue', projectId] as const;

/** `branch` null reads the default branch's queue. */
export function mergeQueueQuery(projectId: string, branch: string | null) {
  return {
    queryKey: [...mergeQueueKey(projectId), branch ?? ''] as const,
    queryFn: (): Promise<MergeQueueView> =>
      trackRateLimit(unwrapResult(githubApi.githubMergeQueue(projectId, branch))),
    staleTime: QUEUE_STALE_MS,
  };
}

/**
 * Re-read the queue now. `shown` is the branch on screen: an explicit refresh
 * fetches it even while the rate limit pauses polling (that query is disabled
 * then, and invalidating a disabled query sends nothing).
 */
export function refreshMergeQueue(
  projectId: string,
  shown?: string | null,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: mergeQueueKey(projectId) });
  if (shown === undefined) return;
  void layer.queryClient
    .fetchQuery({ ...mergeQueueQuery(projectId, shown), staleTime: 0 })
    .catch(() => undefined);
}
