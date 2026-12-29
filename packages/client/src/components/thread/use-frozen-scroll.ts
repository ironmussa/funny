import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { metric } from '@/lib/telemetry';
import { loadThreadScrollPosition, saveThreadScrollPosition } from '@/lib/thread-scroll-position';

import { UNSEEN_DIVIDER_KEY } from './message-list-rows';
import type { MessageListHandle } from './message-list-types';
import {
  devicePixelGap,
  getDistanceFromBottom,
  LOAD_MORE_THRESHOLD_PX,
  resolveScrolledUp,
  STICKY_BOTTOM_THRESHOLD_PX,
  USER_SCROLL_INTENT_MS,
} from './message-stream-scroll-utils';
import type { MessageStreamProps } from './message-stream-types';
import { useUnseenItems } from './use-unseen-items';
import { useVisibleMessageObserver } from './use-visible-message-observer';

type UseFrozenScrollOptions = Pick<
  MessageStreamProps,
  'threadId' | 'messages' | 'pagination' | 'compact' | 'onVisibleMessageChange'
>;

// The saved position only matters once the scroll has stopped, and reading it
// measures rows: it is taken this long after the last scroll event, not on
// every frame of a scroll.
const SAVE_AFTER_SCROLL_MS = 150;

/**
 * Where the "New" line lands, from the viewport's top: below the stuck prompt of
 * its turn, with the end of what the user had read above it.
 */
const UNSEEN_LINE_VIEWPORT_SHARE = 0.3;

/**
 * Scroll orchestration for the frozen viewer. Rows live in normal document
 * flow, so native `overflow-anchor` (set by the shell) keeps the scroll position
 * stable during prepends and streaming growth. This hook only adds what the
 * browser cannot do on its own:
 *
 * - bidirectional infinite scroll via IntersectionObserver sentinels wired to
 *   the existing `hasMore` / `hasMoreAfter` windowed pagination (§6.3),
 * - per-thread position persistence via the list's visible-anchor handle (§6.4),
 * - opening at the "New" line when something was written while the user was away,
 * - sticky-bottom that follows the content's growth unless the user scrolled up
 *   (§6.5) — the one thing native anchoring does NOT do, since it anchors to a
 *   visible row rather than the bottom edge.
 */
export function useFrozenScroll({
  threadId,
  messages,
  pagination,
  compact = false,
  onVisibleMessageChange,
}: UseFrozenScrollOptions) {
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const contentStackRef = useRef<HTMLDivElement>(null);
  const scrollDownRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<MessageListHandle>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);

  // What was written while the user was away: the view goes to the line before it.
  const unseenIds = useUnseenItems({ threadId, messages, pagination, scrollViewportRef });

  const threadIdRef = useRef(threadId);
  const userHasScrolledUpRef = useRef(false);
  // True after an explicit scrollToBottom until the user scrolls manually:
  // keeps layout growth (content-visibility, unfreezing rows, jumpToLatest
  // landing) from tripping `userHasScrolledUpRef` back to true mid-jump.
  const pinningToBottomRef = useRef(false);
  // The offset of the last scroll event or pin: what a scroll event moved from.
  const previousScrollTopRef = useRef(0);

  // Latest pagination state, read from inside stable observers/listeners so
  // they never close over stale flags.
  const paginationRef = useRef(pagination);
  useLayoutEffect(() => {
    threadIdRef.current = threadId;
    paginationRef.current = pagination;
  }, [pagination, threadId]);

  const pinToBottom = useCallback((viewport: HTMLDivElement) => {
    viewport.scrollTop = viewport.scrollHeight;
    previousScrollTopRef.current = viewport.scrollTop;
  }, []);

  /** Shows the scroll-down button away from the bottom; answers whether the viewport is at it. */
  const updateScrollDownButton = useCallback((viewport: HTMLDivElement) => {
    const hasMoreAfter = paginationRef.current?.hasMoreAfter ?? false;
    const hasOverflow = viewport.scrollHeight > viewport.clientHeight + 10;
    const atBottom = getDistanceFromBottom(viewport) <= STICKY_BOTTOM_THRESHOLD_PX && !hasMoreAfter;
    if (scrollDownRef.current) {
      scrollDownRef.current.style.display =
        !pinningToBottomRef.current && ((hasOverflow && !atBottom) || hasMoreAfter)
          ? 'block'
          : 'none';
    }
    return atBottom;
  }, []);

  const saveScrollPosition = useCallback((id: string) => {
    const viewport = scrollViewportRef.current;
    if (!viewport || threadIdRef.current !== id) return;
    const scrollable = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const progress =
      scrollable <= 0 ? 1 : Math.min(1, Math.max(0, viewport.scrollTop / scrollable));
    const hasMoreAfter = paginationRef.current?.hasMoreAfter ?? false;
    const atBottom = getDistanceFromBottom(viewport) <= STICKY_BOTTOM_THRESHOLD_PX && !hasMoreAfter;
    const anchor = atBottom ? null : (messageListRef.current?.captureVisibleAnchor() ?? null);
    saveThreadScrollPosition(id, { progress: atBottom ? 1 : progress, anchor });
  }, []);

  const scrollToBottom = useCallback(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    userHasScrolledUpRef.current = false;
    pinningToBottomRef.current = true;
    if (scrollDownRef.current) scrollDownRef.current.style.display = 'none';
    const p = paginationRef.current;
    if (p?.hasMoreAfter && p.jumpToLatest) {
      p.jumpToLatest();
    }
    pinToBottom(viewport);
    saveScrollPosition(threadIdRef.current);
  }, [pinToBottom, saveScrollPosition]);

  // When a jumpToLatest finishes replacing the window with the newest page,
  // pin straight to the bottom of the new content.
  useLayoutEffect(() => {
    if (!pinningToBottomRef.current) return;
    if (pagination?.hasMoreAfter || pagination?.loadingMore) return;
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    userHasScrolledUpRef.current = false;
    pinToBottom(viewport);
    updateScrollDownButton(viewport);
    saveScrollPosition(threadIdRef.current);
  }, [
    pagination?.hasMoreAfter,
    pagination?.loadingMore,
    pinToBottom,
    saveScrollPosition,
    updateScrollDownButton,
  ]);

  // ── Restore position on thread switch (§6.4) ────────────────────────────
  useLayoutEffect(() => {
    pinningToBottomRef.current = false;
    const viewport = scrollViewportRef.current;
    if (!viewport || !threadId) return;

    const saved = loadThreadScrollPosition(threadId);
    const restore = (): 'bottom' | 'anchor' | 'progress' => {
      if (!saved || saved.progress >= 0.999) {
        userHasScrolledUpRef.current = false;
        pinToBottom(viewport);
        return 'bottom';
      }
      userHasScrolledUpRef.current = true;
      if (saved.anchor && messageListRef.current?.restoreScrollAnchor(saved.anchor)) {
        return 'anchor';
      }
      const scrollable = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollTop = saved.progress * scrollable;
      return 'progress';
    };

    // The list mounts the rows around the scroll offset it last heard of, and
    // the browser reports a new offset only on the next frame: until then the
    // list would mount the rows of the old position and the restored one would
    // paint empty. A scroll event now makes it read the offset in this commit.
    const announce = () => viewport.dispatchEvent(new Event('scroll'));

    const outcome = restore();
    announce();
    metric('thread.scroll_restore', 1, { unit: '1', attributes: { outcome } });
    // content-visibility rows settle their real heights over a couple frames;
    // re-apply so an anchor/progress restore lands precisely.
    const raf1 = requestAnimationFrame(() => {
      if (threadIdRef.current !== threadId) return;
      restore();
      announce();
      updateScrollDownButton(viewport);
    });
    return () => cancelAnimationFrame(raf1);
  }, [pinToBottom, threadId, updateScrollDownButton]);

  // ── Go to the "New" line when the user comes back ────────────────────────
  // A view the user had left higher up stays there: the line is below.
  useLayoutEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!unseenIds?.length || !viewport || userHasScrolledUpRef.current) return;
    const goToLine = () => {
      const offsetFromViewportTop = viewport.clientHeight * UNSEEN_LINE_VIEWPORT_SHARE;
      const found = messageListRef.current?.restoreScrollAnchor({
        key: UNSEEN_DIVIDER_KEY,
        offsetFromViewportTop,
      });
      if (!found) return;
      pinningToBottomRef.current = false;
      previousScrollTopRef.current = viewport.scrollTop;
      // What is new may fit below the line: the view is then at the bottom, and follows it.
      userHasScrolledUpRef.current = getDistanceFromBottom(viewport) > 1;
      viewport.dispatchEvent(new Event('scroll'));
      updateScrollDownButton(viewport);
    };
    goToLine();
    // Rows mounted around the line take their real height in the next frames.
    let frame = requestAnimationFrame(() => {
      goToLine();
      frame = requestAnimationFrame(goToLine);
    });
    return () => cancelAnimationFrame(frame);
  }, [unseenIds, updateScrollDownButton]);

  // ── Native scroll listener: track pin state, persist, toggle button ─────
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    let saveTimer: number | undefined;
    previousScrollTopRef.current = viewport.scrollTop;
    let lastUserInputAt = Number.NEGATIVE_INFINITY;
    const onUserInput = () => {
      lastUserInputAt = performance.now();
      pinningToBottomRef.current = false;
    };
    const onScroll = () => {
      const scrollTop = viewport.scrollTop;
      const userInput = performance.now() - lastUserInputAt <= USER_SCROLL_INTENT_MS;
      if (pinningToBottomRef.current && !userInput) {
        if (
          !(paginationRef.current?.hasMoreAfter ?? false) &&
          getDistanceFromBottom(viewport) > STICKY_BOTTOM_THRESHOLD_PX
        ) {
          viewport.scrollTop = viewport.scrollHeight;
        }
        userHasScrolledUpRef.current = false;
        previousScrollTopRef.current = viewport.scrollTop;
        updateScrollDownButton(viewport);
        return;
      }
      updateScrollDownButton(viewport);
      userHasScrolledUpRef.current = resolveScrolledUp({
        wasScrolledUp: userHasScrolledUpRef.current,
        distanceFromBottom: getDistanceFromBottom(viewport),
        previousScrollTop: previousScrollTopRef.current,
        scrollTop,
        userInput,
      });
      previousScrollTopRef.current = scrollTop;
      window.clearTimeout(saveTimer);
      // The thread the scroll happened in: a save that fires after a switch
      // must not record the next thread's position.
      const scrolledThreadId = threadIdRef.current;
      saveTimer = window.setTimeout(
        () => saveScrollPosition(scrolledThreadId),
        SAVE_AFTER_SCROLL_MS,
      );
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    viewport.addEventListener('wheel', onUserInput, { passive: true });
    viewport.addEventListener('touchmove', onUserInput, { passive: true });
    viewport.addEventListener('pointerdown', onUserInput, { passive: true });
    // On the viewport, not the window: a key typed in another grid column is not
    // input to this one.
    viewport.addEventListener('keydown', onUserInput);
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('wheel', onUserInput);
      viewport.removeEventListener('touchmove', onUserInput);
      viewport.removeEventListener('pointerdown', onUserInput);
      viewport.removeEventListener('keydown', onUserInput);
      // Its dependencies never change, so this is the unmount: the pending
      // save is taken now, and a thread switch keeps the last position.
      window.clearTimeout(saveTimer);
      saveScrollPosition(threadIdRef.current);
    };
  }, [saveScrollPosition, updateScrollDownButton]);

  // ── Sticky-bottom: follow the content's growth unless the user scrolled up ──
  // Observing the content's size covers every way it grows (streamed text, a
  // tool call's output, an image that loads, the status tail), which a
  // fingerprint of the last message did not, and runs after the browser's own
  // layout instead of forcing one on every streamed chunk.
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    const content = contentStackRef.current;
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      if (!userHasScrolledUpRef.current) {
        // A margin is outside the observed box, so this does not run the observer again.
        const height = entries?.[0]?.borderBoxSize?.[0]?.blockSize ?? 0;
        const overflows = viewport.scrollHeight > viewport.clientHeight;
        const gap = overflows ? devicePixelGap(height, window.devicePixelRatio) : 0;
        content.style.marginTop = `${gap}px`;
        pinToBottom(viewport);
      }
      updateScrollDownButton(viewport);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [pinToBottom, updateScrollDownButton]);

  // ── Bidirectional infinite scroll via IntersectionObserver (§6.3) ───────
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    const top = topSentinelRef.current;
    const bottom = bottomSentinelRef.current;
    if (!top && !bottom) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const p = paginationRef.current;
        if (!p || p.loadingMore) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          if (entry.target === top && p.hasMore) {
            // Native overflow-anchor holds the position when older rows are prepended.
            p.load();
          } else if (entry.target === bottom && p.hasMoreAfter && p.loadAfter) {
            p.loadAfter();
          }
        }
      },
      { root: viewport, rootMargin: `${LOAD_MORE_THRESHOLD_PX}px 0px` },
    );
    if (top) observer.observe(top);
    if (bottom) observer.observe(bottom);
    return () => observer.disconnect();
  }, [threadId, pagination?.hasMore, pagination?.hasMoreAfter, pagination?.loadingMore]);

  // The prompt timeline highlights the prompt the user is reading.
  useVisibleMessageObserver({
    compact,
    onVisibleMessageChange,
    scrollViewportRef,
    threadId,
    userHasScrolledUpRef,
  });

  return {
    scrollViewportRef,
    unseenIds,
    contentStackRef,
    scrollDownRef,
    messageListRef,
    topSentinelRef,
    bottomSentinelRef,
    promptPinSpacerHeight: 0,
    scrollToBottom,
  };
}
