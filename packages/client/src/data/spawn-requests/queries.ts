import { spawnRequestsApi, type SpawnRequestView } from '@/lib/api/spawn-requests';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * One thread an agent asked to start on another runner, as its card shows it
 * (openspec spawn-thread-on-another-runner). Answering it anywhere sends the
 * asking thread a follow-up, so a waiting request is read again when that
 * thread's status changes (`refreshOpenSpawnRequests`); the interval covers a
 * follow-up queued behind a running agent.
 */
const POLL_WHILE_OPEN_MS = 30_000;

export const spawnRequestKey = (threadId: string, requestId: string) =>
  ['spawn-requests', threadId, requestId] as const;

const isOpen = (view: SpawnRequestView | undefined) =>
  view?.state === 'pending' || view?.state === 'starting';

export function spawnRequestQuery(threadId: string, requestId: string) {
  const queryKey = spawnRequestKey(threadId, requestId);
  return {
    queryKey,
    queryFn: () => unwrapResult(spawnRequestsApi.get(threadId, requestId)),
    staleTime: 2_000,
    refetchInterval: () =>
      isOpen(getDataLayer().queryClient.getQueryData<SpawnRequestView>(queryKey))
        ? POLL_WHILE_OPEN_MS
        : false,
  };
}

/** Read again the open requests of `threadId` that have a card on screen. */
export function refreshOpenSpawnRequests(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  const { queryClient } = layer;
  void queryClient.invalidateQueries({
    queryKey: ['spawn-requests', threadId],
    refetchType: 'active',
    predicate: ({ queryKey }) => isOpen(queryClient.getQueryData<SpawnRequestView>(queryKey)),
  });
}
