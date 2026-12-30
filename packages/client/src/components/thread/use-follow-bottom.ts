import { type RefObject, useEffect } from 'react';

import { pixelGaps } from './message-stream-scroll-utils';

interface FollowBottomOptions {
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  contentStackRef: RefObject<HTMLDivElement | null>;
  /** The space between the conversation and the dock. */
  dockSpacerRef: RefObject<HTMLDivElement | null>;
  dockRef: RefObject<HTMLDivElement | null>;
  userHasScrolledUpRef: RefObject<boolean>;
  pinToBottom: (viewport: HTMLDivElement) => void;
  updateScrollDownButton: (viewport: HTMLDivElement) => void;
}

/**
 * Sticky-bottom: follows the content's growth unless the user scrolled up.
 * Observing the content's size covers every way it grows (streamed text, a
 * tool call's output, an image that loads, the status tail), which a
 * fingerprint of the last message did not, and runs after the browser's own
 * layout instead of forcing one on every streamed chunk. The dock and the
 * viewport are observed too: their heights decide where the scroll ends.
 */
export function useFollowBottom({
  scrollViewportRef,
  contentStackRef,
  dockSpacerRef,
  dockRef,
  userHasScrolledUpRef,
  pinToBottom,
  updateScrollDownButton,
}: FollowBottomOptions) {
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    const content = contentStackRef.current;
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
    const dock = dockRef.current;
    const heights = { content: 0, dock: 0, viewport: 0 };
    let contentGap = 0;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries ?? []) {
        const height = entry.borderBoxSize?.[0]?.blockSize ?? 0;
        if (entry.target === dock) heights.dock = height;
        else if (entry.target === viewport) heights.viewport = height;
        else heights.content = height;
      }
      const pinned = !userHasScrolledUpRef.current;
      const gaps = pixelGaps({
        ...heights,
        overflows: viewport.scrollHeight > viewport.clientHeight,
        // Moving the content would move the text the user is reading.
        contentGap: pinned ? null : contentGap,
        devicePixelRatio: window.devicePixelRatio,
      });
      contentGap = gaps.content;
      // Neither is inside an observed box, so this does not run the observer again.
      content.style.marginTop = `${gaps.content}px`;
      if (dockSpacerRef.current) dockSpacerRef.current.style.minHeight = `${gaps.dock}px`;
      if (pinned) pinToBottom(viewport);
      updateScrollDownButton(viewport);
    });
    observer.observe(content);
    observer.observe(viewport);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, [
    contentStackRef,
    dockRef,
    dockSpacerRef,
    pinToBottom,
    scrollViewportRef,
    updateScrollDownButton,
    userHasScrolledUpRef,
  ]);
}
