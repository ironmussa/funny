/**
 * The caller's Pulse state (`/pulse`): thread pointer, paused flag, live counts,
 * and active `pulse_index` items. The server stores them; `pulse:updated`
 * Socket.IO events only signal that something changed so every mounted reader
 * re-reads through the shared `DataLayer` `QueryClient`.
 */
import type { PulseStateResponse } from '@funny/shared/contracts/pulse';

import { pulseApi } from '@/lib/api/pulse';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const ROOT = 'pulse';
const STALE_MS = 30_000;
const CHANGE_WAIT_MS = 150;

export const pulseStateQuery = {
  queryKey: [ROOT, 'state'] as const,
  queryFn: (): Promise<PulseStateResponse> =>
    unwrapResult(pulseApi.state({ includeResolved: false, limit: 100 })),
  staleTime: STALE_MS,
};

/** Re-read Pulse state after a user mutation (mark seen, pause/resume, ensure thread). */
export function pulseMayHaveChanged(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: [ROOT] });
}

interface PendingRead {
  timer?: ReturnType<typeof setTimeout>;
}

const pending = new WeakMap<DataLayer, PendingRead>();

/** Apply `pulse:updated`: coalesce bursts and invalidate the shared Pulse query. */
export function applyPulseEvent(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  const entry = pending.get(layer) ?? {};
  pending.set(layer, entry);
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    pulseMayHaveChanged(layer);
  }, CHANGE_WAIT_MS);
}
