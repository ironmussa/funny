import { useEffect, type RefObject } from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';

/** Reports the prompt of the turn the user is reading, once they scrolled up. */
export function useVisibleMessageObserver({
  compact,
  onVisibleMessageChange,
  scrollViewportRef,
  threadId,
  userHasScrolledUpRef,
}: {
  compact: boolean;
  onVisibleMessageChange?: (id: string) => void;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  threadId: string;
  userHasScrolledUpRef: RefObject<boolean>;
}) {
  const onVisibleMessageChangeEvent = useStableCallback((id: string) => {
    onVisibleMessageChange?.(id);
  });

  // The effect cleanup disconnects both observers and clears the mutation debounce timeout.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (compact || !onVisibleMessageChange) return;
    const viewport = scrollViewportRef.current;
    if (!viewport || !threadId) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (!userHasScrolledUpRef.current) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            // SAFETY: observeAll only observes the HTMLElements returned by
            // querySelectorAll<HTMLElement>('[data-user-msg]').
            const id = (entry.target as HTMLElement).dataset.userMsg;
            if (id) onVisibleMessageChangeEvent(id);
          }
        }
      },
      { root: viewport, rootMargin: '-35% 0px -55% 0px', threshold: [0] },
    );

    const observeAll = () => {
      io.disconnect();
      viewport.querySelectorAll<HTMLElement>('[data-user-msg]').forEach((el) => io.observe(el));
    };
    observeAll();

    let debounceTimer: ReturnType<typeof setTimeout>;
    const mo = new MutationObserver(() => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(observeAll, 200);
    });
    mo.observe(viewport, { childList: true, subtree: true });

    return () => {
      io.disconnect();
      mo.disconnect();
      clearTimeout(debounceTimer);
    };
  }, [
    compact,
    onVisibleMessageChange,
    scrollViewportRef,
    threadId,
    userHasScrolledUpRef,
    onVisibleMessageChangeEvent,
  ]);
}
