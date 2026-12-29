import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { spawnRequestsApi, type SpawnRequestView } from '@/lib/api/spawn-requests';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { refreshOpenSpawnRequests, spawnRequestKey } from './queries';

/**
 * Approve or decline a spawn request. Not optimistic: approving starts a
 * thread on another machine, and must not show as started before it is. A
 * refused answer reads the request again, since it may have ended elsewhere.
 */
export function answerSpawnRequest(
  answer: 'approve' | 'decline',
  threadId: string,
  requestId: string,
  layer: DataLayer = getDataLayer(),
): ResultAsync<SpawnRequestView, DomainError> {
  return spawnRequestsApi[answer](threadId, requestId)
    .map((view) => {
      if (!layer.disposed) {
        layer.queryClient.setQueryData(spawnRequestKey(threadId, requestId), view);
      }
      return view;
    })
    .mapErr((error) => {
      refreshOpenSpawnRequests(threadId, layer);
      return error;
    });
}
