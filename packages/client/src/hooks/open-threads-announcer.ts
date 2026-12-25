/**
 * Keeps the server told which threads this browser has open: the grid's mounted
 * columns, on screen or not, and the focused thread. The server joins us to each
 * one's presence room and, when it is shared with us, to its message stream.
 *
 * Only what changed is sent. Room membership dies with the connection, so a new
 * one announces every open thread again.
 */
import { focusedThreadId } from '@/lib/thread-focus';
import { isUnconfirmedThread } from '@/lib/thread-variant';
import type { ThreadState } from '@/stores/thread-state';
import { liveThreadIds } from '@/stores/thread-store-live-refs';
import type { ThreadWithMessages } from '@/stores/thread-types';

/**
 * The loaded open threads. One the server has not confirmed yet is left out: it
 * would be refused.
 */
export function openThreads(state: Pick<ThreadState, 'threadDataById'>): ThreadWithMessages[] {
  const ids = new Set(liveThreadIds());
  const focused = focusedThreadId();
  if (focused) ids.add(focused);
  return [...ids].flatMap((id) => {
    const thread = state.threadDataById[id];
    return thread && !isUnconfirmedThread(thread) ? thread : [];
  });
}

/** Calls `add` / `remove` for what changed between two calls of `sync`. */
export function createSetSync(on: { add: (key: string) => void; remove: (key: string) => void }) {
  let current = new Set<string>();
  return {
    sync(next: Set<string>): void {
      const previous = current;
      current = next;
      for (const key of previous) if (!next.has(key)) on.remove(key);
      for (const key of next) if (!previous.has(key)) on.add(key);
    },
    current: (): string[] => [...current],
  };
}
