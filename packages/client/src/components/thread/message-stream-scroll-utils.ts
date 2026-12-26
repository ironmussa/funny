import type { MessageListScrollAnchor } from './MemoizedMessageList';

export const LOAD_MORE_THRESHOLD_PX = 200;
export const STICKY_BOTTOM_THRESHOLD_PX = 80;
// An upward scroll within this long after wheel/touch/pointer/key input is the
// user's: it releases the bottom pin even inside STICKY_BOTTOM_THRESHOLD_PX.
export const USER_SCROLL_INTENT_MS = 250;
// A move this small is the grid's nudge of a column that came back on screen
// (1px, rounded by the browser), not a scroll away from the bottom.
const SCROLL_NUDGE_PX = 2;
// After a thread switch the virtualized list re-measures row heights over
// several frames, firing scroll events (clamps, content growth) that carry no
// user intent. Scroll events inside this window are treated as layout noise.
export const THREAD_SWITCH_SETTLE_MS = 700;

export type MessageStreamScrollMessage = {
  id: string;
  role?: string;
  content?: string;
  toolCalls?: unknown[];
};

export type ThreadScrollPosition = {
  scrollProgress: number;
  atBottom: boolean;
  userHasScrolledUp: boolean;
  anchor: MessageListScrollAnchor | null;
};

export type ScrollRestoreOutcome = 'skipped' | 'bottom' | 'anchor' | 'progress';

type PaginationProgressState = {
  hasPagination: boolean;
  loadedCount: number;
  paginationTotal?: number;
  paginationWindowStart?: number;
};

/**
 * Whether the view has left the bottom pin after a scroll event.
 *
 * Distance alone is not enough: one wheel notch moves about 40px, inside
 * STICKY_BOTTOM_THRESHOLD_PX, so the view still counted as pinned and the next
 * growth of the content pulled it back down (it shook and never left the
 * bottom). Inside the threshold the user's own direction decides, and a move
 * with no input behind it (scroll anchoring, a clamp) changes nothing.
 *
 * Past the threshold only an upward move leaves the pin. Content that grew
 * between a pin and its scroll event is just as far from the bottom, with the
 * offset where the pin put it: that is not the user, and the thread goes on
 * following.
 */
export function resolveScrolledUp({
  wasScrolledUp,
  distanceFromBottom,
  previousScrollTop,
  scrollTop,
  userInput,
}: {
  wasScrolledUp: boolean;
  distanceFromBottom: number;
  previousScrollTop: number;
  scrollTop: number;
  /** Wheel, touch, pointer or key input came just before this scroll event. */
  userInput: boolean;
}) {
  if (distanceFromBottom > STICKY_BOTTOM_THRESHOLD_PX) {
    return wasScrolledUp || previousScrollTop - scrollTop > SCROLL_NUDGE_PX;
  }
  if (distanceFromBottom <= 1) return false;
  if (userInput && scrollTop < previousScrollTop) return true;
  if (userInput && scrollTop > previousScrollTop) return false;
  return wasScrolledUp;
}

export type BottomPinState = {
  scrollingToBottom: boolean;
  userHasScrolledUp: boolean;
};

/**
 * Whether a scroll event keeps the thread pinned to its bottom.
 *
 * A small wheel/key/touch scroll up stays inside the sticky threshold, so the
 * distance alone kept the view pinned and the next content change or re-pin
 * pulled it back down: the view shook and never left the bottom. An upward
 * move right after real input always releases the pin; inside the threshold
 * the pin only comes back at the true bottom.
 */
export function resolveBottomPin(
  current: BottomPinState,
  event: {
    isScrollingUp: boolean;
    leftTrueBottom: boolean;
    isAtThreadBottom: boolean;
    promptPinned: boolean;
    sinceUserInputMs: number;
  },
): BottomPinState {
  const userScrolledUp =
    event.isScrollingUp && event.leftTrueBottom && event.sinceUserInputMs <= USER_SCROLL_INTENT_MS;
  if (userScrolledUp) return { scrollingToBottom: false, userHasScrolledUp: true };
  if (!current.scrollingToBottom) {
    return {
      scrollingToBottom: false,
      userHasScrolledUp:
        event.promptPinned ||
        !event.isAtThreadBottom ||
        (current.userHasScrolledUp && event.leftTrueBottom),
    };
  }
  if (event.isScrollingUp && !event.isAtThreadBottom) {
    return { scrollingToBottom: false, userHasScrolledUp: true };
  }
  if (event.isAtThreadBottom) return { scrollingToBottom: false, userHasScrolledUp: false };
  return current;
}

export function getDistanceFromBottom(
  viewport: HTMLDivElement,
  metrics: { scrollHeight: number; clientHeight: number } = viewport,
) {
  return Math.max(0, metrics.scrollHeight - viewport.scrollTop - metrics.clientHeight);
}

function getScrollProgress(viewport: HTMLDivElement) {
  const scrollableRange = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  if (scrollableRange <= 0) return 1;
  return Math.min(1, Math.max(0, viewport.scrollTop / scrollableRange));
}

function clampProgress(progress: number) {
  return Math.min(1, Math.max(0, progress));
}

/** True for a number value. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

export function getThreadScrollProgress(
  viewport: HTMLDivElement,
  { hasPagination, loadedCount, paginationTotal, paginationWindowStart }: PaginationProgressState,
) {
  const localProgress = getScrollProgress(viewport);
  if (
    !hasPagination ||
    !isNumber(paginationTotal) ||
    paginationTotal <= 1 ||
    loadedCount <= 0 ||
    !isNumber(paginationWindowStart)
  ) {
    return localProgress;
  }

  const loadedSpan = Math.max(0, loadedCount - 1);
  const globalMessageIndex = paginationWindowStart + localProgress * loadedSpan;
  return clampProgress(globalMessageIndex / Math.max(1, paginationTotal - 1));
}

export function getLocalScrollProgress(
  threadProgress: number,
  { hasPagination, loadedCount, paginationTotal, paginationWindowStart }: PaginationProgressState,
) {
  if (
    !hasPagination ||
    !isNumber(paginationTotal) ||
    paginationTotal <= 1 ||
    loadedCount <= 1 ||
    !isNumber(paginationWindowStart)
  ) {
    return clampProgress(threadProgress);
  }

  const targetMessageIndex = clampProgress(threadProgress) * Math.max(1, paginationTotal - 1);
  return clampProgress((targetMessageIndex - paginationWindowStart) / Math.max(1, loadedCount - 1));
}

export function getFirstMessageId(messages: readonly MessageStreamScrollMessage[]) {
  return messages[0]?.id ?? null;
}

export function getLastMessage(messages: readonly MessageStreamScrollMessage[]) {
  return messages.length > 0 ? messages[messages.length - 1] : undefined;
}

export function getLastUserMessageId(messages: readonly MessageStreamScrollMessage[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'user') return message.id;
  }
  return null;
}

export function getLastVisibleUserMessageId(messages: readonly MessageStreamScrollMessage[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'user' && message.content?.trim()) return message.id;
  }
  return null;
}
