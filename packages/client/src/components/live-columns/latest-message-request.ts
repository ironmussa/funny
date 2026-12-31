import { type RefObject, useEffect } from 'react';
import { create } from 'zustand';

import type { MessageStreamHandle } from '@/components/thread/MessageStream';

import { showThreadInGrid } from './grid-thread-opener';

/**
 * A request for the grid column showing `threadId` to go to the end of its
 * conversation. The column takes it once its conversation is mounted, so a
 * thread that is just being opened gets it too.
 */
export const useLatestMessageRequest = create<{ threadId: string | null }>()(() => ({
  threadId: null,
}));

/**
 * Show the thread in the grid at its last message, whatever the user had
 * scrolled to: for a notice that its run ended, whose result is at the end.
 */
export function showLatestInGrid(threadId: string, navigate: (path: string) => void): void {
  useLatestMessageRequest.setState({ threadId });
  showThreadInGrid(threadId, navigate);
}

export function useLatestMessageScroll(
  streamRef: RefObject<MessageStreamHandle | null>,
  threadId: string,
  loading: boolean,
): void {
  const requested = useLatestMessageRequest((s) => s.threadId === threadId) && !loading;
  useEffect(() => {
    if (!requested) return;
    // In a frame: a conversation just mounted restores its saved position again
    // in its first one, asked for before this. Its "New" line still wins.
    const frame = requestAnimationFrame(() => {
      streamRef.current?.scrollToBottom();
      useLatestMessageRequest.setState({ threadId: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [requested, streamRef]);
}
