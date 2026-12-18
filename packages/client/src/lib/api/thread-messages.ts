/**
 * Messages other threads sent to one of the caller's threads (openspec
 * thread-to-thread-messages), over tRPC. Only the receiving thread's owner
 * reaches these procedures.
 */
import { trpc, trpcCall } from './_trpc';

const procedures = trpc.threadMessages;

export const threadMessagesApi = {
  listHeldThreads: () => trpcCall(() => procedures.listHeldThreads.query()),
  listHeld: (threadId: string) => trpcCall(() => procedures.listHeld.query({ id: threadId })),
  send: (threadId: string, messageId: string) =>
    trpcCall(() => procedures.send.mutate({ id: threadId, messageId })),
  discard: (threadId: string, messageId: string) =>
    trpcCall(() => procedures.discard.mutate({ id: threadId, messageId })),
  setDirect: (threadId: string, direct: boolean) =>
    trpcCall(() => procedures.setDirect.mutate({ id: threadId, direct })),
};
