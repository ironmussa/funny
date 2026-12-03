import { secretRequestsApi, type SecretRequestView } from '@/lib/api/secret-requests';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * One secret request as its card shows it (openspec agent-secret-requests):
 * never a value. Read again every few seconds while it waits for an answer,
 * so a decision in another tab or its expiry shows without a realtime event.
 */

const POLL_WHILE_PENDING_MS = 4_000;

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

/** Record the request as the server answered it after a decision. */
export function storeSecretRequest(view: SecretRequestView, layer: DataLayer = getDataLayer()) {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(secretRequestKey(view.threadId, view.id), view);
}
