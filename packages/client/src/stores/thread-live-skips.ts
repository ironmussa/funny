/**
 * Live messages the WebSocket handlers did not append because a thread's
 * loaded window ends before its newest messages (`hasMoreAfter`), counted per
 * thread. A newer page requested before such a message was stored may not
 * contain it: `loadNewerMessages` compares the count across its request and
 * keeps `hasMoreAfter` when it moved, so the next page fetches the message.
 */
const skippedLiveMessages = new Map<string, number>();

/** Record a live message left to paging. */
export function noteSkippedLiveMessage(threadId: string): void {
  skippedLiveMessages.set(threadId, (skippedLiveMessages.get(threadId) ?? 0) + 1);
}

/** How many live messages of the thread were left to paging so far. */
export function skippedLiveMessageCount(threadId: string): number {
  return skippedLiveMessages.get(threadId) ?? 0;
}

/** Forget the count once the window reached the thread's newest end. */
export function clearSkippedLiveMessages(threadId: string): void {
  skippedLiveMessages.delete(threadId);
}
