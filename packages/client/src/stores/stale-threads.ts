/**
 * Loaded threads that may have missed realtime events while nobody was looking
 * at them. Their next appearance on screen refetches them (`refreshIfStale`).
 */
const staleThreadIds = new Set<string>();

export function markThreadStale(threadId: string): void {
  staleThreadIds.add(threadId);
}

export function isThreadStale(threadId: string): boolean {
  return staleThreadIds.has(threadId);
}

/** The thread was refetched, or its payload is gone. */
export function clearThreadStale(threadId: string): void {
  staleThreadIds.delete(threadId);
}
