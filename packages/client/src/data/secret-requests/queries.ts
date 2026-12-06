import { secretRequestsApi, type SecretRequestView } from '@/lib/api/secret-requests';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * One secret request as its card shows it (openspec agent-secret-requests):
 * never a value. No realtime event says a request was decided elsewhere or
 * expired, but each of those sends the thread a follow-up, so a waiting
 * request is read again when its thread's status changes
 * (`refreshPendingSecretRequests`). The interval only covers a decision whose
 * follow-up is queued behind a running agent: it used to be 4 s, a request
 * every 4 s per waiting card for as long as the tab was open.
 */

export const POLL_WHILE_PENDING_MS = 30_000;

export const secretRequestKey = (threadId: string, requestId: string) =>
  ['secret-requests', threadId, requestId] as const;

export function secretRequestQuery(threadId: string, requestId: string) {
  return {
    queryKey: secretRequestKey(threadId, requestId),
    queryFn: (): Promise<SecretRequestView> =>
      unwrapResult(secretRequestsApi.get(threadId, requestId)),
    staleTime: 2_000,
    // Read from the session's cache: the request this key holds.
    refetchInterval: () =>
      getDataLayer().queryClient.getQueryData<SecretRequestView>(
        secretRequestKey(threadId, requestId),
      )?.state === 'pending'
        ? POLL_WHILE_PENDING_MS
        : false,
  };
}

/** Read again the requests of `threadId` that still wait for an answer and have a card on screen. */
export function refreshPendingSecretRequests(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({
    queryKey: ['secret-requests', threadId],
    refetchType: 'active',
    predicate: (query) =>
      layer.queryClient.getQueryData<SecretRequestView>(query.queryKey)?.state === 'pending',
  });
}

/** Record the request as the server answered it after a decision. */
export function storeSecretRequest(view: SecretRequestView, layer: DataLayer = getDataLayer()) {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(secretRequestKey(view.threadId, view.id), view);
}
