import { codeToursApi, type CodeTourRecord } from '@/lib/api/code-tours';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const codeTourKey = (threadId: string) => ['code-tour', threadId] as const;

export function codeTourQuery(threadId: string) {
  return {
    queryKey: codeTourKey(threadId),
    queryFn: (): Promise<CodeTourRecord | null> =>
      unwrapResult(codeToursApi.getForThread(threadId)),
    staleTime: 30_000,
  };
}

export function setCodeTourCache(
  threadId: string,
  record: CodeTourRecord | null,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(codeTourKey(threadId), record);
}

export function invalidateCodeTour(threadId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: codeTourKey(threadId) });
}
