/**
 * The messages other threads sent to one thread and its owner holds (openspec
 * thread-to-thread-messages), as a session query per receiving thread. The
 * owner's send / discard record the server's answer; the server's
 * `thread:message_held` / `thread:message_decided` events re-read the list.
 */
import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';

import { threadMessagesApi } from '@/lib/api/thread-messages';
import { threadsApi } from '@/lib/api/threads';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const heldKey = (threadId: string) => ['thread-messages', 'held', threadId] as const;

export function heldThreadMessagesQuery(threadId: string) {
  return {
    queryKey: heldKey(threadId),
    queryFn: (): Promise<ThreadMessage[]> => unwrapResult(threadMessagesApi.listHeld(threadId)),
    staleTime: 30_000,
  };
}

/** What a reader that may not see held messages (a sharee) reads instead: never fetched. */
export const NO_HELD_THREAD_MESSAGES = {
  queryKey: ['thread-messages', 'held', 'none'] as const,
  queryFn: (): Promise<ThreadMessage[]> => Promise.resolve([]),
  enabled: false,
};

const HELD_THREADS_KEY = ['thread-messages', 'held-threads'] as const;

/** The session user's threads that have a held message: one request for the whole thread list. */
export const heldThreadIdsQuery = {
  queryKey: HELD_THREADS_KEY,
  queryFn: (): Promise<string[]> => unwrapResult(threadMessagesApi.listHeldThreads()),
  staleTime: 60_000,
};

/** Read the thread's held messages again (a realtime event said they changed). */
export function refreshHeldThreadMessages(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: heldKey(threadId) });
  void layer.queryClient.invalidateQueries({ queryKey: HELD_THREADS_KEY });
}

/** Record the server's answer for one message: a decided one leaves the held list. */
export function writeThreadMessage(
  message: ThreadMessage,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData<ThreadMessage[]>(heldKey(message.toThreadId), (held) => {
    if (!held) return held;
    if (message.state !== 'held') return held.filter((m) => m.id !== message.id);
    return held.map((m) => (m.id === message.id ? message : m));
  });
  void layer.queryClient.invalidateQueries({ queryKey: HELD_THREADS_KEY });
}

/** A `thread:message_held` / `thread:message_decided` event for `threadId`. */
export function applyThreadMessageEvent(threadId: string, layer: DataLayer = getDataLayer()): void {
  if (threadId) refreshHeldThreadMessages(threadId, layer);
}

/** What a message's sender is shown as: its title and where its thread lives. */
export interface ThreadMessageSender {
  id: string;
  title: string;
  projectId: string;
  isScratch?: boolean;
}

/**
 * The sending thread when this session has not loaded its row: read once (one
 * message), so the chip can name it and link to it. The owner reads only their
 * own threads; a sender they cannot read stays unnamed.
 */
export function threadMessageSenderQuery(threadId: string) {
  return {
    queryKey: ['thread-messages', 'sender', threadId] as const,
    queryFn: (): Promise<ThreadMessageSender> =>
      unwrapResult(threadsApi.getThread(threadId, 1)).then((thread) => ({
        id: thread.id,
        title: thread.title,
        projectId: thread.projectId,
        isScratch: thread.isScratch,
      })),
    staleTime: 5 * 60_000,
  };
}

export const NO_THREAD_MESSAGE_SENDER = {
  queryKey: ['thread-messages', 'sender', 'none'] as const,
  queryFn: (): Promise<ThreadMessageSender | null> => Promise.resolve(null),
  enabled: false,
};
