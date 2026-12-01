import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';

import type { MemoizedMessageListHandle } from './MemoizedMessageList';
import {
  getLastUserMessageId,
  getLastVisibleUserMessageId,
  LOAD_MORE_THRESHOLD_PX,
  THREAD_SWITCH_SETTLE_MS,
  type MessageStreamScrollMessage,
} from './message-stream-scroll-utils';
import type { MessageStreamProps } from './message-stream-types';

/** Restores a thread's saved scroll position; the effects ignore the outcome it reports. */
type ApplyThreadScrollPosition = (viewport: HTMLDivElement, threadId: string) => void;
type ViewportCallback = (viewport: HTMLDivElement) => void;

export function useThreadSwitchSettle() {
  const settleRef = useRef<{ threadId: string; until: number } | null>(null);

  const isSettlingThread = useCallback((id: string) => {
    const settle = settleRef.current;
    return settle !== null && settle.threadId === id && Date.now() < settle.until;
  }, []);

  const beginSettle = useCallback((id: string) => {
    settleRef.current = { threadId: id, until: Date.now() + THREAD_SWITCH_SETTLE_MS };
  }, []);

  const clearSettle = useCallback(() => {
    settleRef.current = null;
  }, []);

  return { beginSettle, clearSettle, isSettlingThread };
}

export function useLastUserMessageTracking(messages: readonly MessageStreamScrollMessage[]) {
  const lastVisibleUserMessageIdRef = useRef<string | null>(null);
  useEffect(() => {
    lastVisibleUserMessageIdRef.current = getLastVisibleUserMessageId(messages);
  }, [messages]);

  const lastUserMessageId = useMemo(() => getLastUserMessageId(messages), [messages]);

  return { lastUserMessageId, lastVisibleUserMessageIdRef };
}

export function useThreadSwitchResizeRestore({
  applyThreadScrollPosition,
  contentStackRef,
  isSettlingThread,
  scrollViewportRef,
  threadId,
}: {
  applyThreadScrollPosition: ApplyThreadScrollPosition;
  contentStackRef: RefObject<HTMLDivElement | null>;
  isSettlingThread: (id: string) => boolean;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  threadId: string;
}) {
  const applyThreadScrollPositionEvent = useStableCallback(applyThreadScrollPosition);

  // After a thread switch the virtualized list measures its real row heights
  // over several frames. While the switch is settling, keep the saved position
  // converged as late row measurements resize the content.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const viewport = scrollViewportRef.current;
    const content = contentStackRef.current;
    if (!viewport || !content || !threadId) return;

    let stopped = false;
    const reapplyWhileSettling = () => {
      if (stopped || !isSettlingThread(threadId)) return;
      applyThreadScrollPositionEvent(viewport, threadId);
    };

    const ro = new ResizeObserver(reapplyWhileSettling);
    ro.observe(content);
    const stopTimer = setTimeout(() => {
      stopped = true;
      ro.disconnect();
    }, THREAD_SWITCH_SETTLE_MS);

    return () => {
      stopped = true;
      clearTimeout(stopTimer);
      ro.disconnect();
    };
  }, [
    contentStackRef,
    isSettlingThread,
    scrollViewportRef,
    threadId,
    applyThreadScrollPositionEvent,
  ]);
}

export function useViewportScrollListeners({
  onScrollRef,
  onUserInput,
  scrollViewportRef,
}: {
  onScrollRef: RefObject<() => void>;
  onUserInput: () => void;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
}) {
  useEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    const handleScroll = () => onScrollRef.current();
    viewport.addEventListener('scroll', handleScroll, { passive: true });
    viewport.addEventListener('wheel', onUserInput, { passive: true });
    viewport.addEventListener('touchstart', onUserInput, { passive: true });
    viewport.addEventListener('touchmove', onUserInput, { passive: true });
    viewport.addEventListener('pointerdown', onUserInput, { passive: true });
    window.addEventListener('keydown', onUserInput);
    return () => {
      viewport.removeEventListener('scroll', handleScroll);
      viewport.removeEventListener('wheel', onUserInput);
      viewport.removeEventListener('touchstart', onUserInput);
      viewport.removeEventListener('touchmove', onUserInput);
      viewport.removeEventListener('pointerdown', onUserInput);
      window.removeEventListener('keydown', onUserInput);
    };
  }, [onScrollRef, onUserInput, scrollViewportRef]);
}

const VIEWPORT_RESIZE_SETTLE_MS = 120;

/**
 * A grid/sidebar/pane resize changes every live-column viewport at once. TanStack
 * observes the new rect, but variable-height rows may still be using the range
 * calculated from the previous width. Re-measure after resize settles and then
 * restore the visible anchor (or the bottom pin) without waiting for user scroll.
 */
export function useViewportResizeRecovery({
  messageListRef,
  pinViewportToBottom,
  scrollViewportRef,
  updateStickyMetrics,
  userHasScrolledUpRef,
}: {
  messageListRef: RefObject<MemoizedMessageListHandle | null>;
  pinViewportToBottom: ViewportCallback;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  updateStickyMetrics: ViewportCallback;
  userHasScrolledUpRef: RefObject<boolean>;
}) {
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const viewport = scrollViewportRef.current;
    if (!viewport) return;

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let restoreRafId: number | null = null;
    let pendingRecovery: {
      wasBottomPinned: boolean;
      anchor: ReturnType<MemoizedMessageListHandle['captureVisibleAnchor']>;
    } | null = null;
    let width = viewport.clientWidth;
    let height = viewport.clientHeight;
    const observer = new ResizeObserver(() => {
      // ResizeObserver also fires on observation. Invalidating measured rows
      // then would replace their real heights with estimates just after mount.
      const nextWidth = viewport.clientWidth;
      const nextHeight = viewport.clientHeight;
      if (width === nextWidth && height === nextHeight) return;
      width = nextWidth;
      height = nextHeight;

      // Capture the anchor once at the start of a resize burst (e.g. a 200ms
      // pane animation or sash drag) instead of reading DOM rects every frame.
      if (pendingRecovery === null) {
        const wasBottomPinned = !userHasScrolledUpRef.current;
        pendingRecovery = {
          wasBottomPinned,
          anchor: wasBottomPinned ? null : (messageListRef.current?.captureVisibleAnchor() ?? null),
        };
      }

      if (settleTimer !== null) clearTimeout(settleTimer);
      if (restoreRafId !== null) {
        cancelAnimationFrame(restoreRafId);
        restoreRafId = null;
      }
      settleTimer = setTimeout(() => {
        settleTimer = null;
        const recovery = pendingRecovery;
        pendingRecovery = null;
        messageListRef.current?.remeasure?.();
        restoreRafId = requestAnimationFrame(() => {
          restoreRafId = null;
          if (recovery?.wasBottomPinned && !userHasScrolledUpRef.current) {
            pinViewportToBottom(viewport);
          } else if (recovery?.anchor) {
            messageListRef.current?.restoreScrollAnchor(recovery.anchor);
          }
          updateStickyMetrics(viewport);
        });
      }, VIEWPORT_RESIZE_SETTLE_MS);
    });
    observer.observe(viewport);

    return () => {
      if (settleTimer !== null) clearTimeout(settleTimer);
      if (restoreRafId !== null) cancelAnimationFrame(restoreRafId);
      observer.disconnect();
    };
  }, [
    messageListRef,
    pinViewportToBottom,
    scrollViewportRef,
    updateStickyMetrics,
    userHasScrolledUpRef,
  ]);
}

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

export function useThreadLayoutScrollEffect({
  applyThreadScrollPosition,
  beginSettle,
  lastUserMessageId,
  loadingMore,
  pinViewportToBottom,
  prevLastUserMessageIdRef,
  prevWaitingReasonRef,
  scrolledThreadRef,
  scrollFingerprint,
  scrollViewportRef,
  smoothScrollPendingRef,
  threadId,
  updateStickyMetrics,
  userHasScrolledUpRef,
  waitingReason,
  wasViewportPinnedBeforeLayoutChange,
}: {
  applyThreadScrollPosition: ApplyThreadScrollPosition;
  beginSettle: (id: string) => void;
  lastUserMessageId: string | null;
  loadingMore: boolean;
  pinViewportToBottom: ViewportCallback;
  prevLastUserMessageIdRef: RefObject<string | null>;
  prevWaitingReasonRef: RefObject<MessageStreamProps['waitingReason']>;
  scrolledThreadRef: RefObject<string | null>;
  scrollFingerprint: string;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  smoothScrollPendingRef: RefObject<boolean>;
  threadId: string;
  updateStickyMetrics: ViewportCallback;
  userHasScrolledUpRef: RefObject<boolean>;
  waitingReason: MessageStreamProps['waitingReason'];
  wasViewportPinnedBeforeLayoutChange: (viewport: HTMLDivElement) => boolean;
}) {
  useLayoutEffect(() => {
    const isNewThread = threadId != null && scrolledThreadRef.current !== threadId;
    if (isNewThread) {
      scrolledThreadRef.current = threadId;
    }
    smoothScrollPendingRef.current = false;

    const prevLastUserMessageId = prevLastUserMessageIdRef.current;
    const hasNewUserMessage =
      lastUserMessageId != null && lastUserMessageId !== prevLastUserMessageId;
    prevLastUserMessageIdRef.current = lastUserMessageId;

    const curWaiting = waitingReason;
    const prevWaiting = prevWaitingReasonRef.current;
    prevWaitingReasonRef.current = curWaiting;
    const needsAttention =
      (curWaiting === 'question' || curWaiting === 'permission') && curWaiting !== prevWaiting;

    if (isNewThread) {
      const viewport = scrollViewportRef.current;
      if (viewport) {
        applyThreadScrollPosition(viewport, threadId);
      }
    } else if (hasNewUserMessage) {
      const viewport = scrollViewportRef.current;
      if (viewport) {
        if (prevLastUserMessageId === null) {
          // The message window filled in after the switch; restore instead of
          // treating the async load as a user send.
          beginSettle(threadId);
          applyThreadScrollPosition(viewport, threadId);
        } else {
          userHasScrolledUpRef.current = false;
          pinViewportToBottom(viewport);
        }
      }
    } else if (needsAttention) {
      const viewport = scrollViewportRef.current;
      if (viewport) {
        userHasScrolledUpRef.current = false;
        requestAnimationFrame(() => {
          viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' });
        });
      }
    } else if (!userHasScrolledUpRef.current && !loadingMore) {
      const viewport = scrollViewportRef.current;
      if (viewport && wasViewportPinnedBeforeLayoutChange(viewport)) {
        pinViewportToBottom(viewport);
      } else if (viewport) {
        updateStickyMetrics(viewport);
      }
    }
  }, [
    applyThreadScrollPosition,
    beginSettle,
    lastUserMessageId,
    loadingMore,
    pinViewportToBottom,
    prevLastUserMessageIdRef,
    prevWaitingReasonRef,
    scrolledThreadRef,
    scrollFingerprint,
    scrollViewportRef,
    smoothScrollPendingRef,
    threadId,
    updateStickyMetrics,
    userHasScrolledUpRef,
    waitingReason,
    wasViewportPinnedBeforeLayoutChange,
  ]);
}

function needsMoreContent(viewport: HTMLDivElement) {
  return (
    viewport.clientHeight > 0 &&
    viewport.scrollHeight - viewport.clientHeight < LOAD_MORE_THRESHOLD_PX
  );
}

/** Pagination is driven by scroll events, so a loaded window whose content is
 *  shorter than the viewport (e.g. 50 tool-call rows collapsed into a few
 *  grouped cards) never scrolls and never loads the rest — the thread looks
 *  truncated after a refresh. Keep pulling pages until the viewport overflows
 *  or there is nothing left; newer pages first, since that is the live tail. */
function useFillUnderflowedViewport({
  firstMessageId,
  lastMessageId,
  messageListRef,
  pagination,
  scrollViewportRef,
  threadId,
}: {
  firstMessageId: string | null;
  lastMessageId: string | null;
  messageListRef: RefObject<MemoizedMessageListHandle | null>;
  pagination: MessageStreamProps['pagination'];
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  threadId: string;
}) {
  const hasMore = pagination?.hasMore ?? false;
  const hasMoreAfter = pagination?.hasMoreAfter ?? false;
  const loadingMore = pagination?.loadingMore ?? false;
  // One attempt per loaded window: a failed page leaves the ids unchanged, and
  // retrying on every loadingMore flip would hammer the API in a loop.
  const attemptedWindowRef = useRef<string | null>(null);

  const fill = useStableCallback(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport || !pagination || pagination.loadingMore) return;
    if (!needsMoreContent(viewport)) return;
    const windowKey = `${threadId}:${firstMessageId}:${lastMessageId}`;
    if (attemptedWindowRef.current === windowKey) return;
    attemptedWindowRef.current = windowKey;
    if (pagination.hasMoreAfter && pagination.loadAfter) {
      pagination.loadAfter();
    } else if (pagination.hasMore) {
      messageListRef.current?.captureScrollAnchor();
      pagination.load();
    }
  });

  useEffect(() => {
    if (loadingMore || (!hasMore && !hasMoreAfter)) return;
    // Measure after the list has laid out the newly rendered rows.
    const raf = requestAnimationFrame(() => fill());
    return () => cancelAnimationFrame(raf);
  }, [threadId, firstMessageId, lastMessageId, hasMore, hasMoreAfter, loadingMore, fill]);
}

function usePaginationScrollEffects({
  firstMessageId,
  hasMoreAfter,
  hasPagination,
  lastMessageId,
  loadingMore,
  messageListRef,
  pendingLoadAfterBottomPinRef,
  prevNewestIdRef,
  prevOldestIdRef,
  prevScrollHeightRef,
  rememberScrollTop,
  saveThreadScrollPosition,
  scrollViewportRef,
  threadId,
  updateScrollDownButton,
  updateStickyMetrics,
  userHasScrolledUpRef,
}: {
  firstMessageId: string | null;
  hasMoreAfter: boolean;
  hasPagination: boolean;
  lastMessageId: string | null;
  loadingMore: boolean;
  messageListRef: RefObject<MemoizedMessageListHandle | null>;
  pendingLoadAfterBottomPinRef: RefObject<boolean>;
  prevNewestIdRef: RefObject<string | null>;
  prevOldestIdRef: RefObject<string | null>;
  prevScrollHeightRef: RefObject<number>;
  rememberScrollTop: ViewportCallback;
  saveThreadScrollPosition: (threadId: string, viewport: HTMLDivElement) => void;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  threadId: string;
  updateScrollDownButton: (viewport: HTMLDivElement, isAtBottom: boolean) => void;
  updateStickyMetrics: ViewportCallback;
  userHasScrolledUpRef: RefObject<boolean>;
}) {
  useLayoutEffect(() => {
    if (!hasPagination) return;
    const oldestId = firstMessageId;
    const viewport = scrollViewportRef.current;

    if (viewport && prevOldestIdRef.current && oldestId && prevOldestIdRef.current !== oldestId) {
      userHasScrolledUpRef.current = true;
      messageListRef.current?.restoreScrollAnchor();

      const addedHeight = viewport.scrollHeight - prevScrollHeightRef.current;
      if (addedHeight > 0 && !messageListRef.current) {
        viewport.scrollTop += addedHeight;
        rememberScrollTop(viewport);
      }
    }

    prevOldestIdRef.current = oldestId;
    if (viewport) {
      prevScrollHeightRef.current = viewport.scrollHeight;
    }
  }, [
    firstMessageId,
    hasPagination,
    messageListRef,
    prevOldestIdRef,
    prevScrollHeightRef,
    rememberScrollTop,
    scrollViewportRef,
    userHasScrolledUpRef,
  ]);

  useLayoutEffect(() => {
    if (!hasPagination) return;
    const viewport = scrollViewportRef.current;
    const previousNewestId = prevNewestIdRef.current;
    const shouldPinAfterAppend = pendingLoadAfterBottomPinRef.current;

    if (
      viewport &&
      shouldPinAfterAppend &&
      previousNewestId &&
      lastMessageId !== previousNewestId
    ) {
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollTop = maxScrollTop;
      rememberScrollTop(viewport);
      updateStickyMetrics(viewport);
      saveThreadScrollPosition(threadId, viewport);
      updateScrollDownButton(viewport, !hasMoreAfter);
      pendingLoadAfterBottomPinRef.current = false;
    } else if (shouldPinAfterAppend && !loadingMore) {
      pendingLoadAfterBottomPinRef.current = false;
    }

    prevNewestIdRef.current = lastMessageId;
  }, [
    hasMoreAfter,
    hasPagination,
    lastMessageId,
    loadingMore,
    pendingLoadAfterBottomPinRef,
    prevNewestIdRef,
    rememberScrollTop,
    saveThreadScrollPosition,
    scrollViewportRef,
    threadId,
    updateScrollDownButton,
    updateStickyMetrics,
  ]);
}

export function useMessagePaginationEffects(
  options: Parameters<typeof usePaginationScrollEffects>[0] & {
    pagination: MessageStreamProps['pagination'];
  },
) {
  usePaginationScrollEffects(options);
  useFillUnderflowedViewport(options);
}
