import type { UtilityModelSetting } from '@funny/shared/contracts/profile';

import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';

import type { DataLayer } from '../data-layer';
import { DataRequestError, unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { threadRecapApi, UTILITY_MODEL_UNAVAILABLE, type ThreadRecapRequest } from './api';

/**
 * Thread recaps (openspec `thread-recap`, D5) as session queries keyed by
 * thread and newest message: a recap never goes stale (`staleTime: Infinity`),
 * so reopening a thread with no new activity reuses it, and only a newer
 * message makes a new key. The layer is per session, so a logout drops them.
 * React reads them through `hooks.ts`.
 */

const log = createClientLogger('thread-recap');

function threadRecapKey(threadId: string, newestMessageId: string) {
  return ['thread-recap', threadId, newestMessageId] as const;
}

/** Whether a failed recap request was the utility model's missing credential. */
export function isUtilityModelUnavailable(cause: unknown): boolean {
  return (
    cause instanceof DataRequestError && cause.domainError.message === UTILITY_MODEL_UNAVAILABLE
  );
}

/** Stable identity of the user's utility model setting (`null` = the default). */
export function utilityModelFingerprint(setting: UtilityModelSetting | null | undefined): string {
  return setting ? JSON.stringify([setting.provider, setting.model, setting.baseURL ?? '']) : '';
}

/**
 * The utility model setting a recap failed for with no credential. While the
 * setting stays the same, no other recap is asked for this session: every one
 * would fail the same way. Changing the setting asks again.
 */
export const recapUnavailableQuery = {
  queryKey: ['thread-recap-unavailable'] as const,
  queryFn: (): string | null => null,
  staleTime: Infinity,
  enabled: false,
};

/**
 * Drop the thread's recaps for older newest messages once a newer one is asked
 * for: they are kept forever (`gcTime: Infinity`) and would otherwise pile up
 * one per message for every thread opened in the session. A recap a component
 * still reads is kept.
 */
function dropOlderRecaps(layer: DataLayer, threadId: string, newestMessageId: string): void {
  if (layer.disposed) return;
  layer.queryClient.removeQueries({
    queryKey: ['thread-recap', threadId],
    predicate: (query) => query.queryKey[2] !== newestMessageId && query.getObserversCount() === 0,
  });
}

export function threadRecapQuery(
  threadId: string,
  body: ThreadRecapRequest,
  utilityModel: string,
  layer: DataLayer = getDataLayer(),
) {
  return {
    queryKey: threadRecapKey(threadId, body.newestMessageId),
    queryFn: async (): Promise<string | null> => {
      dropOlderRecaps(layer, threadId, body.newestMessageId);
      try {
        const { recap } = await unwrapResult(threadRecapApi.generate(threadId, body));
        metric('thread.recap.received', 1, {
          unit: '1',
          attributes: { empty: String(recap === null) },
        });
        return recap;
      } catch (error) {
        const unavailable = isUtilityModelUnavailable(error);
        metric('thread.recap.failed', 1, {
          unit: '1',
          attributes: { unavailable: String(unavailable) },
        });
        log.warn('thread recap failed', {
          threadId,
          error: error instanceof Error ? error.message : String(error),
        });
        if (unavailable && !layer.disposed) {
          layer.queryClient.setQueryData(recapUnavailableQuery.queryKey, utilityModel);
        }
        throw error;
      }
    },
    staleTime: Infinity,
    gcTime: Infinity,
    // A failed recap is not asked again for the same newest message: reopening
    // the thread would otherwise run another generation for every open.
    retryOnMount: false,
  };
}

/**
 * Whether a query is a recap's. A recap covers the activity up to its newest
 * message, so missed realtime events cannot make it out of date, and a resync
 * must neither mark it stale nor refetch it (that would generate it again).
 */
export function isThreadRecapQueryKey(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === 'thread-recap' || queryKey[0] === recapUnavailableQuery.queryKey[0];
}
