import { useEffect, type RefObject } from 'react';

import { contentFitsInView } from '@/data/thread-recap/offer';
import { metric } from '@/lib/telemetry';
import { recordThreadFitsInView, useThreadOpenSnapshot } from '@/stores/thread-read-store';

import type { MessageStreamProps } from './message-stream-types';

/**
 * Measures, once per open, whether the whole loaded thread fits in the stream's
 * viewport and records it on the open snapshot (openspec `thread-recap`): a
 * thread the owner sees entirely offers no recap. It waits two frames after
 * the messages render so the list has its measured height. Compact streams
 * (grid columns) do not measure: their viewport is not the thread view's.
 */
export function useReportOpenFit({
  threadId,
  scrollViewportRef,
  messageCount,
  pagination,
  compact,
}: {
  threadId: string | undefined;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  messageCount: number;
  pagination: MessageStreamProps['pagination'];
  compact: boolean;
}): void {
  const snapshot = useThreadOpenSnapshot(threadId);
  const openedAt = snapshot?.openedAt;
  const pending = snapshot?.fitsInView === null;
  const hasMore = pagination?.hasMore ?? false;
  const hasMoreAfter = pagination?.hasMoreAfter ?? false;

  useEffect(() => {
    if (compact || !threadId || openedAt === undefined || !pending || messageCount === 0) return;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const viewport = scrollViewportRef.current;
        if (!viewport) return;
        const fits = contentFitsInView({
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          hasMore,
          hasMoreAfter,
        });
        recordThreadFitsInView(threadId, openedAt, fits);
        metric('thread.open_fits_in_view', 1, { unit: '1', attributes: { fits: String(fits) } });
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [
    compact,
    threadId,
    openedAt,
    pending,
    messageCount,
    hasMore,
    hasMoreAfter,
    scrollViewportRef,
  ]);
}
