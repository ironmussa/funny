import { readThreadRow } from '@/data/threads/read';

import { useThreadReadStore } from './thread-read-store';

/**
 * Mark a thread the user is now looking at (opened in the thread view, or its
 * grid column selected) as read, so its unread blue dot clears. The dot
 * compares with the ROW's `completedAt`, which a run that ended while the
 * thread was not shown stamped with the browser clock, later than the
 * server's: read up to the latest of the row's and `serverCompletedAt`.
 */
export function markThreadSeen(threadId: string, serverCompletedAt?: string | null): void {
  const readUpTo = latestTimestamp(serverCompletedAt, readThreadRow(threadId)?.completedAt);
  if (readUpTo) useThreadReadStore.getState().markRead(threadId, readUpTo);
}

/** The later of two ISO timestamps (the read markers compare them as strings). */
function latestTimestamp(a?: string | null, b?: string | null): string | undefined {
  if (!a) return b ?? undefined;
  if (!b) return a;
  return a >= b ? a : b;
}
