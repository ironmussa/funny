/**
 * A thread a message links to (issue #595), read once when this session has
 * not loaded its row. The answer is adopted as a row (without joining a list),
 * so the link's chip reads its title and status, and their realtime updates,
 * from the threads collection like every other view.
 */
import type { Thread } from '@funny/shared';

import { threadsApi } from '@/lib/api/threads';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { adoptThreadDetail } from './loaders';

export function linkedThreadQuery(threadId: string, layer: DataLayer = getDataLayer()) {
  return {
    queryKey: ['threads', 'linked', threadId] as const,
    queryFn: (): Promise<Thread> =>
      unwrapResult(threadsApi.getThread(threadId, 1)).then((thread) => {
        if (!layer.disposed) adoptThreadDetail(thread, layer);
        return thread;
      }),
    // Read once per session: the adopted row follows realtime updates.
    staleTime: Number.POSITIVE_INFINITY,
    // A thread the user cannot read is not asked for again by each message that links it.
    retryOnMount: false,
  };
}

/** What a reader whose row is loaded asks for instead: never fetched. */
export const NO_LINKED_THREAD = {
  queryKey: ['threads', 'linked', 'none'] as const,
  queryFn: (): Promise<Thread | null> => Promise.resolve(null),
  enabled: false,
};
