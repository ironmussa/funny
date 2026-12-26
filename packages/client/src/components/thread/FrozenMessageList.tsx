import {
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  memo,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { isUserCardMessage, type RenderItem } from '@/lib/render-items';
import { cn } from '@/lib/utils';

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
  buildItemIndexMap,
  buildRowKeyIndexMap,
  buildVirtualRows,
  getRowSectionId,
  type MessageItem,
  type VirtualRow,
} from './MemoizedMessageList.virtualRows';
import { OffscreenRowSkippingContext } from './offscreen-row-skipping-context';
import { PendingToolCallsContext, usePendingToolCallIds } from './pending-tool-calls-context';
import { useVirtualWindow, type VirtualWindow } from './use-virtual-window';

/**
 * Height assumed for a row that has not been mounted where rows have no
 * estimate (the grid, which does not measure texts).
 */
const UNMEASURED_ROW_HEIGHT_PX = 96;
/** How long a jump waits for the list to mount the window around its row. */
const PENDING_JUMP_MS = 2000;

/**
 * A stuck user row. Transparent until its hover footer shows (hover, focus, an
 * open menu): the footer's reserved strip under the card would otherwise be an
 * opaque band over the rows scrolling beneath. It sticks a little below the
 * viewport's top, so the card does not touch the header above it; the
 * `before:` band covers the rows scrolling through that gap. Both are the gap between
 * rows (gap-2): a taller band would cover the end of the row before a card that is
 * not stuck, such as the bottom border of the worktree card.
 */
const STUCK_USER_ROW =
  "sticky top-2 [overflow-anchor:auto] hover:bg-background focus-within:bg-background has-[[data-state=open]]:bg-background before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-2 before:bg-background before:content-['']";

/**
 * Where a stuck message with images sticks (its row's `top`): the images' line
 * (`h-16` in `UserMessageCard`) is above the viewport's top, so only the bubble stays in view and a
 * screenshot does not take the reading space.
 */
const STUCK_ABOVE_BUBBLE = '-top-16';

/** The classes of a stuck user row; one with images and text keeps only its bubble in view. */
function stuckUserRowClass(message: MessageItem['msg'], className: string): string {
  const imagesAboveText = !!message.images?.length && !!message.content?.trim();
  return cn(STUCK_USER_ROW, imagesAboveText && STUCK_ABOVE_BUBBLE, className);
}

/** A sticky user row: the header of its section, stuck to the viewport's top. */
const STICKY_ROW_SELECTOR = '[data-section-msg-id]';

/** The user message a row shows as a card, when it is one. */
function userRowMessage(row: VirtualRow): MessageItem['msg'] | undefined {
  return row.type === 'item' && row.item.type === 'message' && isUserCardMessage(row.item.msg)
    ? row.item.msg
    : undefined;
}

function isUserRow(row: VirtualRow) {
  return userRowMessage(row) !== undefined;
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
 * Rows whose bar is pulled up into the row gap (`-mt-1` in the renderers): it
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
  /** The row's index in the list, which measures the row by this attribute. */
  index: number;
  /** Reports the row's element to the list, which reads its height. */
  measureRef: (element: HTMLElement | null) => void;
};

/**
 * Stands in for a run of rows that are not mounted: one box of their height,
 * so the rows that are mounted keep their place in the list's flow.
 *
 * The browser must not anchor the scroll to it: its top stays where it is
 * while the rows mounted in its place take their real height, so a view whose
 * top edge was inside the box moved by the difference.
 */
function UnmountedRows({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-unmounted-rows=""
      className="h-[var(--unmounted-rows-height)] shrink-0 [overflow-anchor:none]"
      style={{ '--unmounted-rows-height': `${height}px` }}
    />
  );
}

/**
 * What a row shows. Memoized on that (`sameVirtualRow`), because the list
 * rebuilds its row objects on each streamed chunk: without it a chunk
 * re-rendered every mounted row.
 */
const FrozenRowContent = memo(
  function FrozenRowContent(content: VirtualRowContentProps) {
    return <VirtualRowContent {...content} />;
  },
  (prev, next) => {
    // SAFETY: the keys of a props object are the names of its props.
    for (const key of Object.keys(next) as (keyof VirtualRowContentProps)[]) {
      if (key === 'row') continue;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return sameVirtualRow(prev.row, next.row);
  },
);

/**
 * One in-flow row: its box, which the list measures, around its content. The
 * box takes the row's index, which changes for every row when older messages
 * load; the content does not, so it is not rendered again then. Rendering it
 * again replaced the nodes the browser's scroll anchoring held on to, and the
 * view jumped by the height of the loaded page.
 */
function FrozenRow({ estimate, index, measureRef, ...content }: FrozenRowProps) {
  const row = content.row;
  const userMessage = userRowMessage(row);
  const userRow = userMessage !== undefined;
  const offscreenSkipping = useContext(OffscreenRowSkippingContext);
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
      ref={measureRef}
      data-index={index}
      data-virtual-row-key={row.key}
      data-turn-section={getRowSectionId(row)}
      {...(userRow ? { 'data-section-msg-id': userMessage.id } : {})}
      // The band of the bubble is opaque. The strip under it holds the hover footer
      // (model · time · actions): it turns opaque only while that footer shows,
      // so a stuck header does not cut the rows below with an empty band.
      className={
        userRow
          ? stuckUserRowClass(
              userMessage,
              offscreenSkipping ? 'z-20 [transform:translateZ(0)]' : 'z-20',
            )
          : skipsOffscreenPaint
            ? '[contain-intrinsic-size:auto_var(--frozen-row-estimate)] [content-visibility:auto] [overflow-anchor:auto]'
            : '[overflow-anchor:auto]'
      }
      style={rowStyle}
    >
      <FrozenRowContent {...content} />
    </div>
  );
}

/** A run of rows that starts at a user message, which is its sticky header. */
interface RowSection {
  key: string;
  /** Index of the section's first row in the list. */
  start: number;
  rows: VirtualRow[];
}

function renderSection(section: RowSection, children: ReactNode) {
  return (
    <div
      key={section.key}
      data-frozen-section=""
      data-turn-section={getRowSectionId(section.rows[0])}
      className="flex flex-col gap-2"
    >
      {children}
    </div>
  );
}

/**
 * The mounted rows of a virtualized list in their sections, with one spacer
 * for each run of rows that are not mounted: inside a section, and across
 * whole sections.
 */
function renderWindowedSections(
  { indexes, spanHeight }: VirtualWindow,
  sections: RowSection[],
  renderRow: (row: VirtualRow, index: number) => ReactNode,
): ReactNode[] {
  const out: ReactNode[] = [];
  const spacer = (from: number, to: number) => (
    <UnmountedRows key={`unmounted:${from}`} height={spanHeight(from, to)} />
  );
  let cursor = 0;
  let skippedFrom = -1;
  let lastIndex = -1;
  for (const section of sections) {
    const sectionEnd = section.start + section.rows.length - 1;
    lastIndex = sectionEnd;
    const first = cursor;
    cursor = endOfSectionIndexes(indexes, cursor, sectionEnd);
    if (cursor === first) {
      if (skippedFrom === -1) skippedFrom = section.start;
      continue;
    }
    if (skippedFrom !== -1) {
      out.push(spacer(skippedFrom, section.start - 1));
      skippedFrom = -1;
    }
    const mounted = indexes.slice(first, cursor);
    out.push(renderSection(section, renderSectionRows(section, mounted, spacer, renderRow)));
  }
  if (skippedFrom !== -1) out.push(spacer(skippedFrom, lastIndex));
  return out;
}

/**
 * Where the mounted indexes of a section end: the position after the last of
 * `indexes`, from `cursor` on, that is at most `sectionEnd`.
 */
function endOfSectionIndexes(indexes: readonly number[], cursor: number, sectionEnd: number) {
  let end = cursor;
  while (end < indexes.length && indexes[end] <= sectionEnd) end++;
  return end;
}

/** A section's mounted rows, with one spacer for each run of its unmounted rows. */
function renderSectionRows(
  section: RowSection,
  mounted: readonly number[],
  spacer: (from: number, to: number) => ReactNode,
  renderRow: (row: VirtualRow, index: number) => ReactNode,
): ReactNode[] {
  const children: ReactNode[] = [];
  let next = section.start;
  for (const index of mounted) {
    if (index > next) children.push(spacer(next, index - 1));
    children.push(renderRow(section.rows[index - section.start], index));
    next = index + 1;
  }
  const sectionEnd = section.start + section.rows.length - 1;
  if (next <= sectionEnd) children.push(spacer(next, sectionEnd));
  return children;
}

/**
 * The list's scroll controls: capturing and restoring the visible row, and
 * jumping to a row, which first moves the mounted window to it.
 */
function useFrozenListScroll({
  scrollRef,
  containerRef,
  virtualWindow,
  rowIndexByKey,
  rowIndexOfItem,
}: {
  scrollRef: MemoizedMessageListProps['scrollRef'];
  containerRef: RefObject<HTMLDivElement | null>;
  virtualWindow: VirtualWindow;
  rowIndexByKey: ReadonlyMap<string, number>;
  /** The row that shows a message, tool call or event, by the item's id or the row's key. */
  rowIndexOfItem: (id: string) => number | undefined;
}) {
  // ── Scroll anchoring (native): capture the top-most visible row + its offset,
  // restore by nudging scrollTop so the same row lands at the same place. Shares
  // the `[data-virtual-row-key]` contract with the virtual list, so thread-switch
  // position restore wired through MessageStream works unchanged.
  const scrollAnchorRef = useRef<MessageListScrollAnchor | null>(null);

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
      const el = container.querySelector<HTMLElement>(
        `[data-virtual-row-key="${CSS.escape(anchor.key)}"]`,
      );
      if (!el) {
        if (!providedAnchor) scrollAnchorRef.current = null;
        // The row is outside the mounted window: the position comes from the
        // heights the list holds. The caller restores again on the next frame,
        // when the row is mounted, and lands on it exactly.
        const index = rowIndexByKey.get(anchor.key);
        if (index === undefined) return false;
        viewport.scrollTop = virtualWindow.offsetOf(index) - anchor.offsetFromViewportTop;
        return true;
      }
      const vpTop = viewport.getBoundingClientRect().top;
      const currentOffset = el.getBoundingClientRect().top - vpTop;
      viewport.scrollTop += currentOffset - anchor.offsetFromViewportTop;
      if (!providedAnchor) scrollAnchorRef.current = null;
      return true;
    },
    [scrollRef, containerRef, virtualWindow, rowIndexByKey],
  );

  const scrollToRowByAttr = useCallback(
    (attr: string, value: string) => {
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[${attr}="${CSS.escape(value)}"]`,
      );
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return true;
    },
    [containerRef],
  );

  // A jump to a row that is not mounted: the view first moves to where the
  // row's height puts it, and the jump is made when the window around it is
  // mounted.
  const pendingJumpRef = useRef<{ jump: () => boolean; until: number } | null>(null);
  const jumpWhenMounted = useStableCallback((jump: () => boolean, index?: number) => {
    if (jump()) return;
    const viewport = scrollRef.current;
    if (!viewport || index === undefined) return;
    pendingJumpRef.current = { jump, until: performance.now() + PENDING_JUMP_MS };
    viewport.scrollTop = virtualWindow.offsetOf(index) - viewport.clientHeight / 2;
  });
  // Retried as the window moves, until the row is mounted.
  const runPendingJump = useStableCallback(() => {
    const pending = pendingJumpRef.current;
    if (!pending) return;
    if (pending.jump() || performance.now() > pending.until) pendingJumpRef.current = null;
  });
  // The window is a new object on every render: its bounds say when it moved.
  const windowStart = virtualWindow.indexes[0];
  const windowEnd = virtualWindow.indexes.at(-1);
  useEffect(() => {
    runPendingJump();
  }, [windowStart, windowEnd, runPendingJump]);

  const scrollToUserMessagePosition = useCallback(
    (msgId: string) => {
      jumpWhenMounted(
        () =>
          scrollToRowByAttr('data-section-msg-id', msgId) ||
          scrollToRowByAttr('data-item-key', msgId),
        rowIndexOfItem(msgId),
      );
    },
    [scrollToRowByAttr, jumpWhenMounted, rowIndexOfItem],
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
 * Groups rows into sections, each starting at a user message. The sticky
 * header (§6.7) lives INSIDE its section container, so it is bounded by that
 * section: when the section scrolls out the header goes with it and the next
 * section's header takes the top. A flat list of sibling stickies instead
 * piles every header at top:0 (they share one containing block) — the stacking
 * bug. Rows before the first user message form a headerless leading section.
 */
function buildRowSections(virtualRows: VirtualRow[]): RowSection[] {
  const out: RowSection[] = [];
  let current: RowSection | null = null;
  for (const [index, row] of virtualRows.entries()) {
    if (isUserRow(row) || current === null) {
      current = { key: row.key, start: index, rows: [row] };
      out.push(current);
    } else {
      current.rows.push(row);
    }
  }
  return out;
}

/** The index of each row's section start, by row index. */
function buildSectionStarts(sections: RowSection[], rowCount: number): Int32Array {
  const starts = new Int32Array(rowCount);
  for (const section of sections) {
    starts.fill(section.start, section.start, section.start + section.rows.length);
  }
  return starts;
}

/** The list's rows, their sections, and the lookups from keys and items to rows. */
function useFrozenRowModel({
  messages,
  threadEvents,
  compactionEvents,
  threadStatus,
  threadId,
  sessionChanges,
}: Pick<
  MemoizedMessageListProps,
  'messages' | 'threadEvents' | 'compactionEvents' | 'threadStatus' | 'threadId' | 'sessionChanges'
>) {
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
  const sections = useMemo(() => buildRowSections(virtualRows), [virtualRows]);
  const rowKeys = useMemo(() => virtualRows.map((row) => row.key), [virtualRows]);
  const rowIndexByKey = useMemo(() => buildRowKeyIndexMap(virtualRows), [virtualRows]);
  const itemIndexMap = useMemo(
    () => buildItemIndexMap(groupedItems, virtualRows),
    [groupedItems, virtualRows],
  );
  // Stable: the maps are rebuilt on every streamed chunk, and a new function
  // here would re-render every mounted row through the jump callbacks.
  const rowIndexOfItem = useStableCallback(
    (id: string) => itemIndexMap.get(id) ?? rowIndexByKey.get(id),
  );
  const sectionStarts = useMemo(
    () => buildSectionStarts(sections, virtualRows.length),
    [sections, virtualRows.length],
  );
  return {
    groupedItems,
    virtualRows,
    sections,
    rowKeys,
    rowIndexByKey,
    rowIndexOfItem,
    sectionStarts,
  };
}

/**
 * The rows' height estimates. An estimate only seeds the height of a row the
 * browser skips while offscreen. Where that is off (the grid) nothing reads it,
 * so the texts are neither prepared nor measured.
 */
function useFrozenRowEstimates(
  groupedItems: RenderItem[],
  containerRef: RefObject<HTMLDivElement | null>,
) {
  const { fontConfig } = useListFontConfig();
  const containerWidth = useContainerWidth(containerRef);
  const usesEstimates = useContext(OffscreenRowSkippingContext);
  usePretextWarmup(groupedItems, fontConfig, undefined, usesEstimates);
  // An estimate only seeds a row's height until the browser has rendered it
  // (`contain-intrinsic-size: auto` then remembers the real one), so it is
  // computed once per row content and layout, not on every render.
  const estimateCache = useMemo(() => createRowEstimateCache(), []);
  const layoutKey = `${fontConfig.proseFont}:${fontConfig.proseLineHeight}:${fontConfig.codeLineHeight}:${containerWidth}`;
  const estimateOf = (row: VirtualRow) =>
    Math.round(estimateCache.estimate(row, containerWidth, fontConfig, layoutKey));
  return { usesEstimates, estimateOf };
}

/** The value of `FrozenViewerContext`: the scroll root and its shared near-observer. */
function useFrozenViewerValue(scrollRef: MemoizedMessageListProps['scrollRef']) {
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
  return useMemo(() => ({ scrollRootRef: scrollRef, observeNear }), [scrollRef, observeNear]);
}

/** The list's imperative handle, the same contract as the virtual list's. */
function useFrozenListHandle(
  ref: MemoizedMessageListProps['ref'],
  scrollRef: MemoizedMessageListProps['scrollRef'],
  scroll: ReturnType<typeof useFrozenListScroll>,
  rowIndexOfItem: (id: string) => number | undefined,
) {
  const {
    captureScrollAnchor,
    restoreScrollAnchor,
    captureVisibleAnchor,
    scrollToRowByAttr,
    jumpWhenMounted,
  } = scroll;
  useImperativeHandle(
    ref,
    () => ({
      expandToItem: (id: string) => {
        jumpWhenMounted(
          () =>
            scrollToRowByAttr('data-item-key', id) || scrollToRowByAttr('data-virtual-row-key', id),
          rowIndexOfItem(id),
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
      rowIndexOfItem,
      scrollRef,
    ],
  );
}

/**
 * A restored long-thread window can sit before the newest user prompt. Keep
 * that prompt in a separate sticky card until its real row arrives through
 * newer-message pagination; otherwise frozen mode loses the user's current
 * question entirely.
 */
function useDetachedLastUserItem(lastUserMessage: any, messages: any[]) {
  return useMemo(() => {
    if (
      !lastUserMessage ||
      !isUserCardMessage(lastUserMessage) ||
      messages.some((message) => message.id === lastUserMessage.id)
    ) {
      return null;
    }
    return { type: 'message' as const, msg: lastUserMessage };
  }, [lastUserMessage, messages]);
}

type DetachedLastUserCardProps = Pick<
  VirtualRowContentProps,
  | 'onOpenLightbox'
  | 'onFork'
  | 'onRewind'
  | 'onForkAndRewind'
  | 'forkingMessageId'
  | 'rewindDisabled'
  | 'rewindDisabledReason'
  | 'scrollToUserMessagePosition'
> & {
  item: { type: 'message'; msg: any };
  /** Rows are skipped offscreen: the sticky card then owns a paint layer. */
  usesEstimates: boolean;
};

/** The newest user prompt, kept stuck at the top while its row is not loaded. */
function DetachedLastUserCard({ item, usesEstimates, ...renderer }: DetachedLastUserCardProps) {
  return (
    <div
      data-testid="frozen-last-user-context"
      data-section-msg-id={item.msg.id}
      className={
        usesEstimates
          ? stuckUserRowClass(item.msg, 'z-30 [transform:translateZ(0)]')
          : stuckUserRowClass(item.msg, 'z-30')
      }
    >
      <UserMessageRenderer item={item} {...renderer} />
    </div>
  );
}

/**
 * Frozen viewer — the in-flow list renderer of every thread.
 *
 * Unlike `MemoizedMessageList` (absolute-positioned TanStack Virtual rows +
 * hand-rolled scroll anchoring), rows are in normal document flow, so native
 * `overflow-anchor` keeps the position stable during prepends and streaming.
 *
 * Only the rows in view and a buffer around them are mounted
 * (`useVirtualWindow`); each run of the others is one spacer of their height.
 * Mounting every loaded row kept its nodes whatever the browser skipped: a
 * thread of 3,000 rows held 140,000 elements and its tab 2.5 GB. A mounted row
 * outside the viewport is still skipped by the browser via
 * `content-visibility: auto`, at its estimated height
 * (`contain-intrinsic-size`). Text outside the mounted rows is not in the
 * page, so it is found with the thread's own search (Ctrl+F), which asks the
 * server, not with the browser's find-in-page. A grid column's rows are not
 * skipped offscreen and have no estimate: an unmounted row counts as
 * `UNMEASURED_ROW_HEIGHT_PX` until it has been mounted once.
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
  ...props
}: MemoizedMessageListProps) {
  const { scrollRef } = props;
  const pendingToolCalls = usePendingToolCallIds(props.messages, props.threadStatus);
  const model = useFrozenRowModel(props);

  const containerRef = useRef<HTMLDivElement>(null);
  const { usesEstimates, estimateOf } = useFrozenRowEstimates(model.groupedItems, containerRef);
  const virtualWindow = useVirtualWindow({
    rowKeys: model.rowKeys,
    indexByKey: model.rowIndexByKey,
    estimateRowHeight: (index) =>
      usesEstimates ? estimateOf(model.virtualRows[index]) : UNMEASURED_ROW_HEIGHT_PX,
    sectionStartOf: (index) => model.sectionStarts[index] ?? index,
    scrollRef,
    containerRef,
  });

  const scroll = useFrozenListScroll({
    scrollRef,
    containerRef,
    virtualWindow,
    rowIndexByKey: model.rowIndexByKey,
    rowIndexOfItem: model.rowIndexOfItem,
  });
  useFrozenListHandle(ref, scrollRef, scroll, model.rowIndexOfItem);

  const frozenCtxValue = useFrozenViewerValue(scrollRef);
  const detachedLastUserItem = useDetachedLastUserItem(props.lastUserMessage, props.messages);

  const renderRow = (row: VirtualRow, index: number) => (
    <FrozenRow
      key={row.key}
      row={row}
      index={index}
      measureRef={virtualWindow.measureElement}
      estimate={usesEstimates ? estimateOf(row) : 0}
      threadId={props.threadId}
      changeSummaryRunning={props.changeSummaryRunning}
      onSessionReverted={props.onSessionReverted}
      snapshotMap={props.snapshotMap}
      isWaiting={props.threadStatus === 'waiting'}
      onSend={props.onSend}
      onToolRespond={props.onToolRespond}
      onOpenLightbox={props.onOpenLightbox}
      onFork={props.onFork}
      onRewind={props.onRewind}
      onForkAndRewind={props.onForkAndRewind}
      forkingMessageId={props.forkingMessageId}
      rewindDisabled={props.rewindDisabled}
      rewindDisabledReason={props.rewindDisabledReason}
      scrollToUserMessagePosition={scroll.scrollToUserMessagePosition}
    />
  );

  return (
    <FrozenViewerContext.Provider value={frozenCtxValue}>
      <PendingToolCallsContext.Provider value={pendingToolCalls}>
        <div
          ref={containerRef}
          data-testid="frozen-message-list"
          // gap-2 = VIRTUAL_ROW_GAP_PX (8px), which the height estimates assume.
          className="flex flex-col gap-2"
        >
          {detachedLastUserItem ? (
            <DetachedLastUserCard
              item={detachedLastUserItem}
              usesEstimates={usesEstimates}
              onOpenLightbox={props.onOpenLightbox}
              onFork={props.onFork}
              onRewind={props.onRewind}
              onForkAndRewind={props.onForkAndRewind}
              forkingMessageId={props.forkingMessageId}
              rewindDisabled={props.rewindDisabled}
              rewindDisabledReason={props.rewindDisabledReason}
              scrollToUserMessagePosition={scroll.scrollToUserMessagePosition}
            />
          ) : null}
          {renderWindowedSections(virtualWindow, model.sections, renderRow)}
        </div>
      </PendingToolCallsContext.Provider>
    </FrozenViewerContext.Provider>
  );
});
