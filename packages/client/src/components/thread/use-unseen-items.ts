import { type RefObject, useLayoutEffect, useRef } from 'react';

import { GRID_SCROLLER_ATTR } from '@/components/live-columns/grid-cell-in-view';
import {
  createThreadSight,
  type SeenWindow,
  type ThreadSight,
  useUnseenItemIds,
} from '@/stores/thread-seen-store';

import type { MessageStreamProps } from './message-stream-types';

/** Less of the conversation than this on screen is a column at the edge, not one being read. */
const IN_VIEW_RATIO = 0.3;

/**
 * Whether the conversation is on screen as it mounts, before the observer says
 * so: waiting for it would paint the thread at its end and then jump.
 */
function isInViewNow(viewport: HTMLElement): boolean {
  const box = viewport.getBoundingClientRect();
  const frame = viewport.closest(`[${GRID_SCROLLER_ATTR}]`)?.getBoundingClientRect();
  const left = Math.max(box.left, frame?.left ?? 0);
  const right = Math.min(box.right, frame?.right ?? window.innerWidth);
  return box.width > 0 && box.height > 0 && right - left >= box.width * IN_VIEW_RATIO;
}

/**
 * What was written in the thread while its conversation was not on screen, by
 * item id, oldest first. A grid column in view counts as on screen whether or
 * not it is selected; one scrolled away, a hidden view and a hidden page do not.
 */
export function useUnseenItems({
  threadId,
  messages,
  pagination,
  scrollViewportRef,
}: Pick<MessageStreamProps, 'threadId' | 'messages' | 'pagination'> & {
  scrollViewportRef: RefObject<HTMLDivElement | null>;
}): readonly string[] | undefined {
  const hasOlder = pagination?.hasMore ?? false;
  const hasNewer = pagination?.hasMoreAfter ?? false;
  const windowRef = useRef<SeenWindow>({ messages, hasOlder, hasNewer });
  const sightRef = useRef<ThreadSight | null>(null);

  useLayoutEffect(() => {
    windowRef.current = { messages, hasOlder, hasNewer };
  }, [messages, hasOlder, hasNewer]);

  useLayoutEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport || !threadId) return;
    const sight = createThreadSight(threadId, windowRef.current);
    sightRef.current = sight;
    let inView = isInViewNow(viewport);
    const look = () => sight.look({ inView, pageShown: document.visibilityState !== 'hidden' });
    look();
    document.addEventListener('visibilitychange', look);
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              inView = (entries.at(-1)?.intersectionRatio ?? 0) >= IN_VIEW_RATIO;
              look();
            },
            { threshold: IN_VIEW_RATIO },
          );
    observer?.observe(viewport);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', look);
      sight.dispose();
      sightRef.current = null;
    };
  }, [threadId, scrollViewportRef]);

  useLayoutEffect(() => {
    sightRef.current?.update({ messages, hasOlder, hasNewer });
  }, [messages, hasOlder, hasNewer]);

  return useUnseenItemIds(threadId);
}
