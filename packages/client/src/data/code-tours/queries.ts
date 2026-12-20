import { codeToursApi, type CodeTourListItem, type CodeTourRecord } from '@/lib/api/code-tours';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const CODE_TOURS_LIST_KEY = ['code-tours'] as const;
const codeTourKey = (threadId: string) => ['code-tour', threadId] as const;

export function codeToursListQuery() {
  return {
    queryKey: CODE_TOURS_LIST_KEY,
    queryFn: (): Promise<CodeTourListItem[]> => unwrapResult(codeToursApi.list()),
    staleTime: 15_000,
  };
}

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
  void layer.queryClient.invalidateQueries({ queryKey: CODE_TOURS_LIST_KEY });
}

export function invalidateCodeTour(threadId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: codeTourKey(threadId) });
  void layer.queryClient.invalidateQueries({ queryKey: CODE_TOURS_LIST_KEY });
}

export function refreshCodeTours(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: CODE_TOURS_LIST_KEY });
}
