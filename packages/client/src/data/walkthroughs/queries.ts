import { walkthroughsApi, type WalkthroughRecord } from '@/lib/api/walkthroughs';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const walkthroughKey = (threadId: string) => ['walkthrough', threadId] as const;

export function walkthroughQuery(threadId: string) {
  return {
    queryKey: walkthroughKey(threadId),
    queryFn: (): Promise<WalkthroughRecord | null> =>
      unwrapResult(walkthroughsApi.getForThread(threadId)),
    staleTime: 30_000,
  };
}

export function setWalkthroughCache(
  threadId: string,
  record: WalkthroughRecord | null,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(walkthroughKey(threadId), record);
}

export function invalidateWalkthrough(threadId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: walkthroughKey(threadId) });
}
