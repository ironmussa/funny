import type { MergeQueueView } from '@funny/shared';

import { useDataLayer, useDataQuery } from '../hooks';
import { githubRateLimitQuery } from '../pull-requests/queries';
import { mergeQueueQuery } from './queries';

/** Poll often while something is queued, slowly while the queue is empty. */
const ACTIVE_POLL_MS = 20_000;
const IDLE_POLL_MS = 120_000;

export interface MergeQueueRead {
  queue: MergeQueueView | undefined;
  loading: boolean;
  error: string | null;
  rateLimited: boolean;
}

/** A branch's merge queue (`branch` null: the default branch's), polled while `visible`. */
export function useMergeQueue(
  projectId: string | undefined,
  branch: string | null,
  visible: boolean,
): MergeQueueRead {
  const rateLimited = useDataQuery(githubRateLimitQuery).data ?? false;
  const enabled = Boolean(projectId) && visible && !rateLimited;
  const queueQuery = mergeQueueQuery(projectId ?? '', branch);
  // Read on every render (each answer re-renders), so the interval follows the last answer.
  const cached = useDataLayer().queryClient.getQueryData<MergeQueueView>(queueQuery.queryKey);
  const active = (cached?.entries.length ?? 0) > 0;
  const query = useDataQuery({
    ...queueQuery,
    enabled,
    refetchInterval: enabled ? (active ? ACTIVE_POLL_MS : IDLE_POLL_MS) : undefined,
  });
  return {
    queue: projectId ? query.data : undefined,
    loading: query.isFetching,
    error: query.error ? query.error.message : null,
    rateLimited,
  };
}
