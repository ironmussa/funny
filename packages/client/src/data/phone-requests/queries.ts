import type { PhoneRequestView } from '@funny/shared/phone-connect';

import { deviceApi } from '@/lib/api/device';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * An agent's request for a phone as its card shows it (openspec
 * `device-connect-phone`, D9). The runner tells its user's browsers when its
 * device book changes (`device-session:leases`), which is when a waiting request
 * is read again; the interval only covers an event that was lost.
 */
const POLL_WHILE_PENDING_MS = 60_000;

const ROOT_KEY = 'phone-requests';

const phoneRequestKey = (threadId: string, requestId: string) =>
  [ROOT_KEY, threadId, requestId] as const;

const cached = (layer: DataLayer, key: readonly unknown[]) =>
  layer.queryClient.getQueryData<PhoneRequestView>(key);

export function phoneRequestQuery(threadId: string, requestId: string) {
  const queryKey = phoneRequestKey(threadId, requestId);
  return {
    queryKey,
    queryFn: (): Promise<PhoneRequestView> =>
      unwrapResult(deviceApi.phoneRequest(threadId, requestId)),
    staleTime: 2_000,
    refetchInterval: () =>
      cached(getDataLayer(), queryKey)?.state === 'pending' ? POLL_WHILE_PENDING_MS : false,
  };
}

/** Read again the requests that still wait and have a card on screen. */
export function refreshPendingPhoneRequests(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({
    queryKey: [ROOT_KEY],
    refetchType: 'active',
    predicate: (query) => cached(layer, query.queryKey)?.state === 'pending',
  });
}

/** Record the request as the runner answered it after a decision. */
export function storePhoneRequest(view: PhoneRequestView, layer: DataLayer = getDataLayer()) {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(phoneRequestKey(view.threadId, view.id), view);
}
