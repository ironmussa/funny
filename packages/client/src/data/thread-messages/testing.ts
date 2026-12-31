import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { heldThreadIdsQuery, heldThreadMessagesQuery } from './queries';

/** Seed the messages a thread holds for its owner into their cached read (tests and stories). */
export function seedHeldThreadMessages(
  threadId: string,
  messages: ThreadMessage[],
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(heldThreadMessagesQuery(threadId).queryKey, messages);
}

/** Seed which threads have a held message, as the thread list reads it (tests and stories). */
export function seedHeldThreadIds(threadIds: string[], layer: DataLayer = getDataLayer()): void {
  layer.queryClient.setQueryData(heldThreadIdsQuery.queryKey, threadIds);
}
