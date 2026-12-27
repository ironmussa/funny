import type { MergeQueueEntry, MergeQueueView } from '@funny/shared';

import { useCachedQueryPart, useDataLayer, useDataQueries, useDataQuery } from '../hooks';
import { githubRateLimitQuery } from '../pull-requests/queries';
import type { QueryStatusView } from '../query-client';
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

/** A repository with no merge queue, or whose queue cannot be read, is asked now and then. */
const NO_QUEUE_POLL_MS = 10 * 60_000;

export interface MergeQueuesRead {
  /** Some of the repositories merge through a queue. */
  enabled: boolean;
  /** The queued pull requests, one repository after the other, each in merge order. */
  entries: MergeQueueEntry[];
}

/**
 * The merge queues of the projects' default branches together, for the app
 * toolbar's count. It reads the Merge queue tool's query, so they share requests.
 */
export function useMergeQueuesIn(projectIds: readonly string[]): MergeQueuesRead {
  const rateLimited = useDataQuery(githubRateLimitQuery).data ?? false;
  const results = useDataQueries(
    projectIds.map((projectId) => ({
      ...mergeQueueQuery(projectId, null),
      enabled: !rateLimited,
      refetchInterval: ({ state }: QueryStatusView) => {
        // SAFETY: the state of `mergeQueueQuery`, whose data is a MergeQueueView.
        const queue = state.data as MergeQueueView | undefined;
        if (state.status === 'error' || queue?.enabled === false) return NO_QUEUE_POLL_MS;
        return queue && queue.entries.length > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS;
      },
    })),
  );
  return {
    enabled: results.some((result) => result.data?.enabled),
    entries: results.flatMap((result) => result.data?.entries ?? []),
  };
}

/**
 * A pull request's entry in the merge queue of its project's default branch,
 * as last read; undefined when it is not queued. It asks GitHub nothing: the
 * app toolbar's count (`useMergeQueuesIn`) keeps the queues of the picked
 * projects fresh. `prUrl` keeps a pull request of another repository (a
 * project's fork) from matching by its number alone.
 */
export function useQueuedPullRequest(
  projectId: string | undefined,
  prNumber: number,
  prUrl?: string,
): MergeQueueEntry | undefined {
  return useCachedQueryPart(mergeQueueQuery(projectId ?? '', null), (queue) =>
    projectId
      ? queue.entries.find(
          ({ pr }) =>
            pr.number === prNumber && (!prUrl || pr.url.toLowerCase() === prUrl.toLowerCase()),
        )
      : undefined,
  );
}
