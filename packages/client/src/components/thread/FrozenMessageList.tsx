import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  memo,
  type CSSProperties,
  type RefObject,
} from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { isUserCardMessage } from '@/lib/render-items';

import {
  createNearObserver,
  FrozenViewerContext,
  type ObserveNear,
} from './frozen-message-context';
import { sameVirtualRow } from './frozen-row-equality';
import {
  useContainerWidth,
  useGroupedRenderItems,
  useListFontConfig,
  usePretextWarmup,
} from './MemoizedMessageList.hooks';
import { createRowEstimateCache } from './MemoizedMessageList.measurement';
import {
  UserMessageRenderer,
  VirtualRowContent,
  type VirtualRowContentProps,
} from './MemoizedMessageList.renderers';
import type {
  MemoizedMessageListProps,
  MessageListScrollAnchor,
} from './MemoizedMessageList.types';
import {
  buildVirtualRows,
  getRowSectionId,
  type VirtualRow,
} from './MemoizedMessageList.virtualRows';
import { OffscreenRowSkippingContext } from './offscreen-row-skipping-context';
import { PendingToolCallsContext, usePendingToolCallIds } from './pending-tool-calls-context';
import { useStagedRows } from './use-staged-rows';

/**
 * Height of a row that waits for its step where rows have no estimate (the
 * grid, which does not measure texts).
 */
const DEFERRED_ROW_HEIGHT_PX = 96;
/** Rows rendered above a restored scroll position, so the view has content over it. */
const ROWS_ABOVE_RESTORED_ANCHOR = 10;

/** A sticky user row: the header of its section, stuck to the viewport's top. */
const STICKY_ROW_SELECTOR = '[data-section-msg-id]';

/** The id of the user message a row shows as a card, when it is one. */
function userRowMessageId(row: VirtualRow): string | undefined {
  return row.type === 'item' && row.item.type === 'message' && isUserCardMessage(row.item.msg)
    ? row.item.msg.id
    : undefined;
}

function isUserRow(row: VirtualRow) {
  return userRowMessageId(row) !== undefined;
}

interface VisibleRow {
  row: HTMLElement;
  top: number;
}

/**
 * The rows that reach below the viewport's top, in document order. Sections
 * first: the ones above the viewport are skipped with one measurement each
 * instead of one per row.
 */
function* rowsReachingBelow(container: HTMLElement, vpTop: number): Generator<VisibleRow> {
  for (const section of container.querySelectorAll<HTMLElement>('[data-frozen-section]')) {
    if (section.getBoundingClientRect().bottom <= vpTop) continue;
    for (const row of section.querySelectorAll<HTMLElement>('[data-virtual-row-key]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > vpTop) yield { row, top: rect.top };
    }
  }
}

/**
 * The row a saved scroll position is anchored to: the first visible one that
 * is not a stuck section header. A stuck header sits at the viewport's top
 * wherever the user is inside its section, so it says nothing about the
 * position: anchoring to it reopened the thread at the start of the section.
 * It is used only when no other row is visible.
 */
function findVisibleAnchorRow(container: HTMLElement, vpTop: number): VisibleRow | null {
  let stickyFallback: VisibleRow | null = null;
  for (const visible of rowsReachingBelow(container, vpTop)) {
    if (!visible.row.matches(STICKY_ROW_SELECTOR)) return visible;
    if (!stickyFallback) stickyFallback = visible;
  }
  return stickyFallback;
}

/**
 * Rows whose bar is pulled up into the row gap (`-mt-3` in the renderers): it
 * paints above the row's own box, which `content-visibility` clips (it implies
 * paint containment), cutting the top of "Task completed at …".
 */
function pullsIntoRowGap(row: FrozenRowProps['row']): boolean {
  if (row.type === 'turn-end') return true;
  return (
    row.type === 'item' &&
    row.item.type === 'thread-event' &&
    row.item.event.type === 'turn_outcome'
  );
}

type FrozenRowProps = VirtualRowContentProps & {
  /** Height the browser assumes for the row until it has rendered it once. */
  estimate: number;
  /** The row waits for its step (`useStagedRows`): it shows a placeholder. */
  deferred: boolean;
};

/**
 * One in-flow row. Memoized on what the row shows (`sameVirtualRow`), because
 * the list mounts every loaded row and rebuilds its row objects on each
 * streamed chunk: without it a chunk re-rendered the whole thread.
 */
const FrozenRow = memo(
  function FrozenRow({ estimate, deferred, ...content }: FrozenRowProps) {
    const row = content.row;
    const userMessageId = userRowMessageId(row);
    const userRow = userMessageId !== undefined;
    const offscreenSkipping = useContext(OffscreenRowSkippingContext);
    if (deferred) {
      // Same attributes as the row, so a saved position can be restored to it.
      return (
        <div
          data-virtual-row-key={row.key}
          data-turn-section={getRowSectionId(row)}
          data-deferred-row=""
          {...(userRow ? { 'data-section-msg-id': userMessageId } : {})}
          className="h-[var(--frozen-row-estimate)] [overflow-anchor:auto]"
          style={{
            '--frozen-row-estimate': `${estimate > 0 ? estimate : DEFERRED_ROW_HEIGHT_PX}px`,
          }}
        />
      );
    }
    // Sticky user rows own a paint layer (`translateZ(0)`): avoids a trailing
    // ghost of the stuck header when neighboring content-visibility rows
    // repaint during scroll. Other rows skip offscreen paint natively.
    // Where no row is skipped (the grid) there is no ghost to avoid, and a layer
    // per user message of every column only cost GPU memory (~65 MB for 73 rows).
    const skipsOffscreenPaint = offscreenSkipping && !userRow && !pullsIntoRowGap(row);
    const rowStyle: CSSProperties | undefined = skipsOffscreenPaint
      ? { '--frozen-row-estimate': `${estimate}px` }
      : undefined;
    return (
      <div
        data-virtual-row-key={row.key}
        data-turn-section={getRowSectionId(row)}
        {...(userRow ? { 'data-section-msg-id': userMessageId } : {})}
        // Opaque bg so content scrolling under the stuck header cannot bleed
        // through the transparent padding around the card.
        className={
          userRow
            ? offscreenSkipping
              ? 'bg-background sticky top-0 z-20 [transform:translateZ(0)] [overflow-anchor:auto]'
              : 'bg-background sticky top-0 z-20 [overflow-anchor:auto]'
            : skipsOffscreenPaint
              ? '[contain-intrinsic-size:auto_var(--frozen-row-estimate)] [content-visibility:auto] [overflow-anchor:auto]'
              : '[overflow-anchor:auto]'
        }
        style={rowStyle}
      >
        <VirtualRowContent {...content} />
      </div>
    );
  },
  (prev, next) => {
    // SAFETY: the keys of a props object are the names of its props.
    for (const key of Object.keys(next) as (keyof FrozenRowProps)[]) {
      if (key === 'row') continue;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return sameVirtualRow(prev.row, next.row);
  },
);

/**
 * The list's scroll controls: capturing and restoring the visible row, and
 * jumping to a row, which first renders the rows that still wait for their step.
 */
function useFrozenListScroll({
  scrollRef,
  containerRef,
  virtualRows,
  deferred,
  mountFrom,
}: {
  scrollRef: MemoizedMessageListProps['scrollRef'];
  containerRef: RefObject<HTMLDivElement | null>;
  virtualRows: VirtualRow[];
  deferred: number;
  mountFrom: (index: number) => void;
}) {
  // ── Scroll anchoring (native): capture the top-most visible row + its offset,
  // restore by nudging scrollTop so the same row lands at the same place. Shares
  // the `[data-virtual-row-key]` contract with the virtual list, so thread-switch
  // position restore wired through MessageStream works unchanged.
  const scrollAnchorRef = useRef<MessageListScrollAnchor | null>(null);

  /** Renders the row of `key` and the ones after it, when they still wait. */
  const mountRowsFromKey = useStableCallback((key: string) => {
    if (deferred === 0) return;
    const index = virtualRows.findIndex((row) => row.key === key);
    if (index !== -1) mountFrom(index - ROWS_ABOVE_RESTORED_ANCHOR);
  });

  const captureVisibleAnchor = useCallback((): MessageListScrollAnchor | null => {
    const viewport = scrollRef.current;
    const container = containerRef.current;
    if (!viewport || !container) return null;
    const vpTop = viewport.getBoundingClientRect().top;
    const anchor = findVisibleAnchorRow(container, vpTop);
    return anchor
      ? { key: anchor.row.dataset.virtualRowKey!, offsetFromViewportTop: anchor.top - vpTop }
      : null;
  }, [scrollRef, containerRef]);

  const captureScrollAnchor = useCallback(() => {
    scrollAnchorRef.current = captureVisibleAnchor();
  }, [captureVisibleAnchor]);

  const restoreScrollAnchor = useCallback(
    (providedAnchor?: MessageListScrollAnchor) => {
      const viewport = scrollRef.current;
      const container = containerRef.current;
      const anchor = providedAnchor ?? scrollAnchorRef.current;
      if (!viewport || !container || !anchor) return false;
      // The position is restored onto the row's placeholder; its content and
      // the rows after it follow in the next render.
      mountRowsFromKey(anchor.key);
      const el = container.querySelector<HTMLElement>(
        `[data-virtual-row-key="${CSS.escape(anchor.key)}"]`,
      );
      if (!el) {
        if (!providedAnchor) scrollAnchorRef.current = null;
        return false;
      }
      const vpTop = viewport.getBoundingClientRect().top;
      const currentOffset = el.getBoundingClientRect().top - vpTop;
      viewport.scrollTop += currentOffset - anchor.offsetFromViewportTop;
      if (!providedAnchor) scrollAnchorRef.current = null;
      return true;
    },
    [scrollRef, containerRef, mountRowsFromKey],
  );

  const scrollToRowByAttr = useCallback(
    (attr: string, value: string) => {
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[${attr}="${CSS.escape(value)}"]:not([data-deferred-row])`,
      );
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return true;
    },
    [containerRef],
  );

  // A jump to a row that still waits for its step: every row is rendered, and
  // the jump is made once they are.
  const pendingJumpRef = useRef<(() => boolean) | null>(null);
  const jumpWhenMounted = useStableCallback((jump: () => boolean) => {
    if (jump() || deferred === 0) return;
    pendingJumpRef.current = jump;
    mountFrom(0);
  });
  useEffect(() => {
    if (deferred !== 0) return;
    const jump = pendingJumpRef.current;
    pendingJumpRef.current = null;
    jump?.();
  }, [deferred]);

  const scrollToUserMessagePosition = useCallback(
    (msgId: string) => {
      jumpWhenMounted(
        () =>
          scrollToRowByAttr('data-section-msg-id', msgId) ||
          scrollToRowByAttr('data-item-key', msgId),
      );
    },
    [scrollToRowByAttr, jumpWhenMounted],
  );

  return {
    captureScrollAnchor,
    restoreScrollAnchor,
    captureVisibleAnchor,
    scrollToRowByAttr,
    jumpWhenMounted,
    scrollToUserMessagePosition,
  };
}

/**
 * Frozen viewer — the in-flow list renderer of every thread.
 *
 * Unlike `MemoizedMessageList` (absolute-positioned TanStack Virtual rows +
 * hand-rolled scroll anchoring), every loaded row is mounted in normal document
 * flow. Offscreen work is skipped by the browser via `content-visibility: auto`;
 * `contain-intrinsic-size: auto <estimate>` seeds a height and the `auto`
 * keyword makes the UA remember each row's real rendered size, so scrolling back
 * does not re-measure or jump. Because rows stay in flow, native
 * `overflow-anchor` keeps the position stable during prepends/streaming and
 * find-in-page (Ctrl+F) can reach offscreen rows — the whole point of the
 * frozen viewer.
 *
 * This reuses the existing per-row renderer (`VirtualRowContent`) and the same
 * imperative handle contract as the virtual list, so it drops into
 * `MessageStream` with the surrounding chrome untouched. It also
 * provides `FrozenViewerContext`, which makes assistant markdown freeze to
 * static HTML offscreen (`FrozenMessage`) so memory stays bounded by the visible
 * rows. The sticky section header is still pending (§6.7).
 */
export const FrozenMessageList = memo(function FrozenMessageList({
  ref,
  messages,
  lastUserMessage,
  threadEvents,
  compactionEvents,
  threadId,
  threadStatus,
  snapshotMap,
  onSend,
  onOpenLightbox,
  onToolRespond,
  onFork,
  onRewind,
  onForkAndRewind,
  forkingMessageId,
  rewindDisabled,
  rewindDisabledReason,
  scrollRef,
  sessionChanges,
  changeSummaryRunning,
  onSessionReverted,
}: MemoizedMessageListProps) {
  const { fontConfig } = useListFontConfig();

  const isWaiting = threadStatus === 'waiting';
  const pendingToolCalls = usePendingToolCallIds(messages, threadStatus);

  const groupedItems = useGroupedRenderItems(
    messages,
    threadEvents,
    compactionEvents,
    threadStatus,
    threadId,
  );
  const virtualRows = useMemo(
    () => buildVirtualRows(groupedItems, sessionChanges),
    [groupedItems, sessionChanges],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const containerWidth = useContainerWidth(containerRef);
  // A row's estimate only seeds the height of a row the browser skips while
  // offscreen. Where that is off (the grid) nothing reads it, so the texts are
  // neither prepared nor measured.
  const usesEstimates = useContext(OffscreenRowSkippingContext);
  usePretextWarmup(groupedItems, fontConfig, undefined, usesEstimates);
  // An estimate only seeds a row's height until the browser has rendered it
  // (`contain-intrinsic-size: auto` then remembers the real one), so it is
  // computed once per row content and layout, not on every render.
  const estimateCache = useMemo(() => createRowEstimateCache(), []);
  const layoutKey = `${fontConfig.proseFont}:${fontConfig.proseLineHeight}:${fontConfig.codeLineHeight}:${containerWidth}`;

  const { deferred, mountFrom } = useStagedRows(virtualRows.length);
  const {
    captureScrollAnchor,
    restoreScrollAnchor,
    captureVisibleAnchor,
    scrollToRowByAttr,
    jumpWhenMounted,
    scrollToUserMessagePosition,
  } = useFrozenListScroll({ scrollRef, containerRef, virtualRows, deferred, mountFrom });

  useImperativeHandle(
    ref,
    () => ({
      expandToItem: (id: string) => {
        jumpWhenMounted(
          () =>
            scrollToRowByAttr('data-item-key', id) || scrollToRowByAttr('data-virtual-row-key', id),
        );
      },
      hasHiddenItems: () => (scrollRef.current?.scrollTop ?? 0) > 0,
      captureScrollAnchor,
      restoreScrollAnchor,
      captureVisibleAnchor,
    }),
    [
      captureScrollAnchor,
      restoreScrollAnchor,
      captureVisibleAnchor,
      scrollToRowByAttr,
      jumpWhenMounted,
      scrollRef,
    ],
  );

  // Created on the first message that asks, in an effect: the scroll viewport
  // element exists by then, and a ref is not read during render.
  const nearObserverRef = useRef<ObserveNear | null>(null);
  const observeNear = useCallback<ObserveNear>(
    (el, onChange) => {
      if (!nearObserverRef.current) {
        nearObserverRef.current = createNearObserver(() => scrollRef.current);
      }
      return nearObserverRef.current(el, onChange);
    },
    [scrollRef],
  );
  const frozenCtxValue = useMemo(
    () => ({ scrollRootRef: scrollRef, observeNear }),
    [scrollRef, observeNear],
  );

  // A restored long-thread window can sit before the newest user prompt. Keep
  // that prompt in a separate sticky card until its real row arrives through
  // newer-message pagination; otherwise frozen mode loses the user's current
  // question entirely.
  const detachedLastUserItem = useMemo(() => {
    if (
      !lastUserMessage ||
      !isUserCardMessage(lastUserMessage) ||
      messages.some((message) => message.id === lastUserMessage.id)
    ) {
      return null;
    }
    return { type: 'message' as const, msg: lastUserMessage };
  }, [lastUserMessage, messages]);

  // Group rows into sections, each starting at a user message. The sticky
  // header (§6.7) lives INSIDE its section container, so it is bounded by that
  // section: when the section scrolls out the header goes with it and the next
  // section's header takes the top. A flat list of sibling stickies instead
  // piles every header at top:0 (they share one containing block) — the stacking
  // bug. Rows before the first user message form a headerless leading section.
  const sections = useMemo(() => {
    const out: { key: string; start: number; rows: typeof virtualRows }[] = [];
    let current: { key: string; start: number; rows: typeof virtualRows } | null = null;
    for (const [index, row] of virtualRows.entries()) {
      if (isUserRow(row) || current === null) {
        current = { key: row.key, start: index, rows: [row] };
        out.push(current);
      } else {
        current.rows.push(row);
      }
    }
    return out;
  }, [virtualRows]);

  const renderRow = (row: VirtualRow, index: number) => (
    <FrozenRow
      key={row.key}
      row={row}
      deferred={index < deferred}
      estimate={
        usesEstimates
          ? Math.round(estimateCache.estimate(row, containerWidth, fontConfig, layoutKey))
          : 0
      }
      threadId={threadId}
      changeSummaryRunning={changeSummaryRunning}
      onSessionReverted={onSessionReverted}
      snapshotMap={snapshotMap}
      isWaiting={isWaiting}
      onSend={onSend}
      onToolRespond={onToolRespond}
      onOpenLightbox={onOpenLightbox}
      onFork={onFork}
      onRewind={onRewind}
      onForkAndRewind={onForkAndRewind}
      forkingMessageId={forkingMessageId}
      rewindDisabled={rewindDisabled}
      rewindDisabledReason={rewindDisabledReason}
      scrollToUserMessagePosition={scrollToUserMessagePosition}
    />
  );

  return (
    <FrozenViewerContext.Provider value={frozenCtxValue}>
      <PendingToolCallsContext.Provider value={pendingToolCalls}>
        <div
          ref={containerRef}
          data-testid="frozen-message-list"
          // gap-4 = VIRTUAL_ROW_GAP_PX (16px), which the height estimates assume.
          className="flex flex-col gap-4"
        >
          {detachedLastUserItem ? (
            <div
              data-testid="frozen-last-user-context"
              data-section-msg-id={detachedLastUserItem.msg.id}
              className={
                usesEstimates
                  ? 'bg-background sticky top-0 z-30 [transform:translateZ(0)] [overflow-anchor:auto]'
                  : 'bg-background sticky top-0 z-30 [overflow-anchor:auto]'
              }
            >
              <UserMessageRenderer
                item={detachedLastUserItem}
                onOpenLightbox={onOpenLightbox}
                onFork={onFork}
                onRewind={onRewind}
                onForkAndRewind={onForkAndRewind}
                forkingMessageId={forkingMessageId}
                rewindDisabled={rewindDisabled}
                rewindDisabledReason={rewindDisabledReason}
                scrollToUserMessagePosition={scrollToUserMessagePosition}
              />
            </div>
          ) : null}
          {sections.map((section) => (
            <div
              key={section.key}
              data-frozen-section=""
              data-turn-section={getRowSectionId(section.rows[0])}
              className="flex flex-col gap-4"
            >
              {section.rows.map((row, offset) => renderRow(row, section.start + offset))}
            </div>
          ))}
        </div>
      </PendingToolCallsContext.Provider>
    </FrozenViewerContext.Provider>
  );
});
