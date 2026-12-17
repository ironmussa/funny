import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';

import { useDataQuery } from '../hooks';
import { useThreadById } from '../threads/hooks';
import {
  heldThreadIdsQuery,
  heldThreadMessagesQuery,
  NO_HELD_THREAD_MESSAGES,
  NO_THREAD_MESSAGE_SENDER,
  threadMessageSenderQuery,
  type ThreadMessageSender,
} from './queries';

/**
 * The messages other threads sent to `threadId` that wait for its owner;
 * `undefined` while loading. With `enabled` false (not the owner) nothing is
 * requested: the server would answer 404.
 */
export function useHeldThreadMessages(
  threadId: string | undefined,
  enabled = true,
): ThreadMessage[] | undefined {
  return useDataQuery(
    enabled && threadId ? heldThreadMessagesQuery(threadId) : NO_HELD_THREAD_MESSAGES,
  ).data;
}

/**
 * Does `threadId` have a message from another thread waiting for its owner to
 * send or discard? One request answers every row of the thread list.
 */
export function useThreadHasHeldMessage(threadId: string): boolean {
  const ids = useDataQuery(heldThreadIdsQuery).data;
  return ids?.includes(threadId) ?? false;
}

/**
 * The thread that sent a message: the loaded row when this session has it,
 * else read once. `undefined` while unknown (the chip then names no title).
 */
export function useThreadMessageSender(threadId: string): ThreadMessageSender | undefined {
  const row = useThreadById(threadId);
  const fetched = useDataQuery(
    row ? NO_THREAD_MESSAGE_SENDER : threadMessageSenderQuery(threadId),
  ).data;
  if (row) {
    return { id: row.id, title: row.title, projectId: row.projectId, isScratch: row.isScratch };
  }
  return fetched ?? undefined;
}
