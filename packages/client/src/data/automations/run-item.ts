import type { InboxItem } from '@funny/shared';

import { automationsApi } from '@/lib/api/automations';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * One run on its own page, for the runs the inbox does not list: one whose
 * check still runs, and one that found nothing new.
 */
const keyOf = (runId: string) => ['automation-run', runId] as const;

export function runItemQuery(runId: string) {
  return {
    queryKey: keyOf(runId),
    queryFn: (): Promise<InboxItem> => unwrapResult(automationsApi.getAutomationRun(runId)),
    staleTime: 5_000,
  };
}

/** The run started, ended or changed: its page asks for it again. */
export function refreshRunItem(runId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: keyOf(runId) });
}
