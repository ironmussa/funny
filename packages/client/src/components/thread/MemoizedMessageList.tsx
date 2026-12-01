import { useVirtualizer } from '@tanstack/react-virtual';
import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useReducer,
  memo,
  useImperativeHandle,
} from 'react';
import { flushSync } from 'react-dom';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { findNearestPrecedingUserMessageItem, isUserCardMessage } from '@/lib/render-items';
import { cn } from '@/lib/utils';

import {
  useContainerWidth,
  useGroupedRenderItems,
  useListFontConfig,
  useListScrollMargin,
  usePretextWarmup,
  useSyncRenderOnScrollCorrection,
} from './MemoizedMessageList.hooks';
import {
  buildFallbackVirtualItems,
  createRowEstimateCache,
  estimateItemHeight,
  getRowBottomFromRenderedOffset,
  getMeasuredLastRowBottom,
  getObservedBlockSize,
  getVirtualContentHeight,
  INITIAL_FALLBACK_RENDER_COUNT,
  VIRTUAL_OVERSCAN,
  VIRTUAL_ROW_GAP_PX,
  type RowEstimateCache,
} from './MemoizedMessageList.measurement';
import { UserMessageRenderer, VirtualRowContent } from './MemoizedMessageList.renderers';
import type {
  MemoizedMessageListProps,
  MessageListScrollAnchor,
} from './MemoizedMessageList.types';
import {
  buildItemIndexMap,
  buildRowKeyIndexMap,
  buildUserRowVirtualIndices,
  buildVirtualRows,
  getRowSectionId,
  getLeadingUserItem,
  getVirtualRowsSignature,
  shouldReserveLeadingStickySpace,
  type MessageItem,
  type VirtualRow,
} from './MemoizedMessageList.virtualRows';
export type {
  MemoizedMessageListHandle,
  MemoizedMessageListProps,
  MessageListScrollAnchor,
} from './MemoizedMessageList.types';
import { PendingToolCallsContext, usePendingToolCallIds } from './pending-tool-calls-context';

const STICKY_SECTION_VISIBILITY_EPSILON_PX = 1;

function isUserRow(
  row: VirtualRow,
): row is Extract<VirtualRow, { type: 'item' }> & { item: MessageItem } {
  return row.type === 'item' && row.item.type === 'message' && isUserCardMessage(row.item.msg);
}

/** Custom comparator for MemoizedMessageList — avoids re-renders when only
 *  unrelated activeThread properties changed (cost, contextUsage, etc.).
 *  NOTE: threadStatus IS included because tool cards like AskUserQuestion and
 *  ExitPlanMode conditionally render the "Respond" button based on whether the
 *  thread is in 'waiting' status. Without this, the button won't appear when
 *  agent:status arrives after the tool_call event. 'stopped' matters too: the
 *  thread's latest stop leaves the timeline while the thread stays stopped, and
 *  'running' decides which tool calls show as in progress. */
const COMPARED_PROPS = [
  'ref',
  'messages',
  'leadingUserMessage',
  'threadEvents',
  'compactionEvents',
  'threadId',
  'sessionChanges',
  'changeSummaryRunning',
  'onSessionReverted',
  'snapshotMap',
  'onSend',
  'onOpenLightbox',
  'onToolRespond',
  'onFork',
  'onRewind',
  'onForkAndRewind',
  'forkingMessageId',
  'rewindDisabled',
  'rewindDisabledReason',
  'scrollRef',
] as const satisfies readonly (keyof MemoizedMessageListProps)[];

/** The only thread statuses the list renders differently. */
function listStatus(status: string | undefined): string {
  return status === 'waiting' || status === 'stopped' || status === 'running' ? status : 'other';
}

function messageListAreEqual(prev: MemoizedMessageListProps, next: MemoizedMessageListProps) {
  return (
    COMPARED_PROPS.every((key) => prev[key] === next[key]) &&
    listStatus(prev.threadStatus) === listStatus(next.threadStatus)
  );
}

/**
 * Bottom of the lowest measured row. Every row measured in a frame publishes
 * one max-bottom update, instead of one state update (and a scan of the whole
 * cache) per row.
 */
function useMaxRowBottom() {
  // One cache per list instance; rows write it from their measurement callbacks.
  const [measuredRowBottomCache] = useState(() => new Map<string, number>());
  const [measuredContentBottom, setMeasuredContentBottom] = useState(0);
  const measuredBottomRafRef = useRef<number | null>(null);
  const scheduleMeasuredContentBottom = useCallback(() => {
    if (measuredBottomRafRef.current !== null) return;
    measuredBottomRafRef.current = requestAnimationFrame(() => {
      measuredBottomRafRef.current = null;
      let nextMeasuredBottom = 0;
      measuredRowBottomCache.forEach((value) => {
        nextMeasuredBottom = Math.max(nextMeasuredBottom, value);
      });
      setMeasuredContentBottom((prev) =>
        Math.abs(prev - nextMeasuredBottom) > 1 ? nextMeasuredBottom : prev,
      );
    });
  }, [measuredRowBottomCache]);
  useEffect(
    () => () => {
      if (measuredBottomRafRef.current !== null) {
        cancelAnimationFrame(measuredBottomRafRef.current);
      }
    },
    [],
  );
  return {
    measuredRowBottomCache,
    measuredContentBottom,
    setMeasuredContentBottom,
    scheduleMeasuredContentBottom,
  };
}

/** True for a number value. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

/** Memoized message list with true virtualization over loaded grouped items. */
export const MemoizedMessageList = memo(
  // eslint-disable-next-line max-lines-per-function, react-doctor/no-giant-component -- Legacy virtualized renderer; this pass only extracts measurement and row helpers.
  function MemoizedMessageList({
    ref,
    messages,
    leadingUserMessage,
    threadEvents,
    compactionEvents,
    threadId,
    threadStatus,
    knownIds: _knownIds,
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
    // ── Font config: dynamic based on global font size setting ──
    const { fontSize: globalFontSize, fontConfig } = useListFontConfig();

    const isWaiting = threadStatus === 'waiting';
    const pendingToolCalls = usePendingToolCallIds(messages, threadStatus);

    const groupedItems = useGroupedRenderItems(
      messages,
      threadEvents,
      compactionEvents,
      threadStatus,
      threadId,
    );
    const leadingUserItem = useMemo(
      () => getLeadingUserItem(leadingUserMessage, messages),
      [leadingUserMessage, messages],
    );

    /* ── Virtualized rendering ─────────────────────────────────────── */

    const heightCacheRef = useRef<Map<string, number> | null>(null);
    if (heightCacheRef.current === null) {
      heightCacheRef.current = new Map();
    }
    const heightCache = heightCacheRef.current;
    const rowEstimateCacheRef = useRef<RowEstimateCache | null>(null);
    if (rowEstimateCacheRef.current === null) {
      rowEstimateCacheRef.current = createRowEstimateCache();
    }
    const rowEstimateCache = rowEstimateCacheRef.current;
    const {
      measuredRowBottomCache,
      measuredContentBottom,
      setMeasuredContentBottom,
      scheduleMeasuredContentBottom,
    } = useMaxRowBottom();
    const itemContainerRef = useRef<HTMLDivElement>(null);
    const stickySectionContentRef = useRef<HTMLDivElement>(null);
    const listScrollMargin = useListScrollMargin(scrollRef, itemContainerRef);
    const [measuredLeadingStickyHeight, setMeasuredLeadingStickyHeight] = useState(0);

    // ── Container width for pretext estimation ───────────────────────
    const containerWidth = useContainerWidth(itemContainerRef);

    const layoutKey = `${threadId}:${globalFontSize}:${Math.round(containerWidth)}`;
    const prevLayoutKeyRef = useRef(layoutKey);

    const rowBottomKey = `${threadId}:${Math.round(listScrollMargin)}`;
    const prevRowBottomKeyRef = useRef(rowBottomKey);
    // Signature seen by the last measurement pass; null until the first one.
    const prevRowsSignatureRef = useRef<string | null>(null);

    const virtualRows = useMemo(
      () => buildVirtualRows(groupedItems, sessionChanges),
      [groupedItems, sessionChanges],
    );
    const virtualRowsSignature = useMemo(() => getVirtualRowsSignature(virtualRows), [virtualRows]);
    const shouldReserveLeadingStickySpaceValue = shouldReserveLeadingStickySpace(
      leadingUserItem,
      virtualRows[0],
    );
    const estimatedLeadingStickySpacerHeight = useMemo(() => {
      if (!leadingUserItem) return 0;
      return estimateItemHeight(leadingUserItem, containerWidth, fontConfig) + VIRTUAL_ROW_GAP_PX;
    }, [containerWidth, fontConfig, leadingUserItem]);
    const leadingStickySpacerHeight = shouldReserveLeadingStickySpaceValue
      ? Math.max(measuredLeadingStickyHeight, estimatedLeadingStickySpacerHeight)
      : 0;

    const rowKeyIndexMap = useMemo(() => buildRowKeyIndexMap(virtualRows), [virtualRows]);
    const userRowVirtualIndices = useMemo(
      () => buildUserRowVirtualIndices(virtualRows),
      [virtualRows],
    );
    const itemIndexMap = useMemo(
      () => buildItemIndexMap(groupedItems, virtualRows),
      [groupedItems, virtualRows],
    );

    const scrollTopAtLastScrollEventRef = useRef<number | null>(null);
    const renderOnScrollCorrection = useSyncRenderOnScrollCorrection(
      scrollRef,
      scrollTopAtLastScrollEventRef,
    );

    const rowVirtualizer = useVirtualizer<HTMLElement, HTMLElement>({
      count: virtualRows.length,
      getScrollElement: () => scrollRef.current,
      getItemKey: (index) => virtualRows[index]?.key ?? index,
      estimateSize: (index) => {
        const row = virtualRows[index];
        return (
          heightCache.get(row?.key ?? '') ??
          rowEstimateCache.estimate(row, containerWidth, fontConfig, layoutKey)
        );
      },
      gap: VIRTUAL_ROW_GAP_PX,
      overscan: VIRTUAL_OVERSCAN,
      scrollMargin: listScrollMargin,
      measureElement: (element, entry) => {
        const key = element.dataset.virtualRowKey;
        const height = getObservedBlockSize(entry) ?? element.getBoundingClientRect().height;
        if (key && height > 0) {
          heightCache.set(key, height);

          const bottom = getRowBottomFromRenderedOffset(element, height);
          if (bottom !== undefined && bottom > 0) {
            measuredRowBottomCache.set(key, bottom);
            scheduleMeasuredContentBottom();
          }
        }
        return height;
      },
      // Scroll events re-render through React's scheduler instead of a
      // synchronous flushSync, so mounting rows never blocks the scroll handler.
      useFlushSync: false,
      onChange: renderOnScrollCorrection,
    });
    // No `shouldAdjustScrollPositionOnItemSizeChange` override: TanStack's
    // default compensates the first measurement of a row above the viewport,
    // which is what keeps scrolling up stable. Skipping it while the user
    // scrolls made a tall row (a diff, a long error list) push the content
    // down by its estimate error, so the view jumped to older messages.

    const resetAndMeasureMountedRows = useCallback(() => {
      const mountedRows = itemContainerRef.current?.querySelectorAll<HTMLElement>(
        '[data-virtual-row-key][data-index]',
      );

      // `measure()` invalidates every cached size, including mounted rows whose
      // DOM height did not change. ResizeObserver will not report those rows
      // again, so immediately seed the virtualizer with their real heights to
      // prevent following rows from being positioned using small estimates.
      rowVirtualizer.measure();
      rowVirtualizer.getVirtualItems();

      mountedRows?.forEach((element) => {
        const index = Number(element.dataset.index);
        const key = element.dataset.virtualRowKey;
        const height = element.getBoundingClientRect().height;
        if (!Number.isInteger(index) || !key || height <= 0) return;
        heightCache.set(key, height);
        rowVirtualizer.resizeItem(index, height);
      });
    }, [heightCache, rowVirtualizer]);

    const measureRowsEvent = useStableCallback(resetAndMeasureMountedRows);

    useLayoutEffect(() => {
      const layoutChanged = prevLayoutKeyRef.current !== layoutKey;
      const rowBottomChanged = prevRowBottomKeyRef.current !== rowBottomKey;

      // Never mutate measurement caches or schedule React state while rendering.
      // Grid columns can all resize in the same commit; doing this in render left
      // TanStack with an empty/stale visible range until the next scroll event.
      if (layoutChanged) {
        prevLayoutKeyRef.current = layoutKey;
        heightCache.clear();
      }
      if (layoutChanged || rowBottomChanged) {
        prevRowBottomKeyRef.current = rowBottomKey;
        measuredRowBottomCache.clear();
        setMeasuredContentBottom((prev) => (prev === 0 ? prev : 0));
        measureRowsEvent();
      }

      // While a reply streams in, rows are only appended: existing rows keep
      // their keys and indices, so their cached sizes stay valid and the
      // virtualizer measures the new rows through measureElement. A full reset
      // (measure() plus a getBoundingClientRect of every mounted row, up to
      // three times) on each new row was the per-update layout cost on long
      // threads. Anything else (a row inserted, removed or re-keyed) still
      // resets.
      const previousSignature = prevRowsSignatureRef.current;
      prevRowsSignatureRef.current = virtualRowsSignature;
      const appendedOnly =
        !layoutChanged &&
        !rowBottomChanged &&
        previousSignature !== null &&
        previousSignature !== '' &&
        virtualRowsSignature.startsWith(`${previousSignature}\n`);
      if (appendedOnly) return;

      let secondRafId: number | null = null;
      const firstRafId = requestAnimationFrame(() => {
        measureRowsEvent();
        secondRafId = requestAnimationFrame(measureRowsEvent);
      });

      return () => {
        cancelAnimationFrame(firstRafId);
        if (secondRafId !== null) cancelAnimationFrame(secondRafId);
      };
    }, [
      measureRowsEvent,
      containerWidth,
      globalFontSize,
      heightCache,
      layoutKey,
      listScrollMargin,
      measuredRowBottomCache,
      rowBottomKey,
      setMeasuredContentBottom,
      threadId,
      virtualRowsSignature,
    ]);

    const virtualItems = rowVirtualizer.getVirtualItems();
    const shouldUseVirtualFallback = virtualItems.length === 0 && virtualRows.length > 0;
    const fallbackVirtualItems = useMemo(
      () =>
        shouldUseVirtualFallback
          ? buildFallbackVirtualItems(
              virtualRows,
              heightCache,
              containerWidth,
              fontConfig,
              INITIAL_FALLBACK_RENDER_COUNT,
            )
          : [],
      [containerWidth, fontConfig, heightCache, shouldUseVirtualFallback, virtualRows],
    );
    const visibleVirtualItems = shouldUseVirtualFallback ? fallbackVirtualItems : virtualItems;
    const fallbackContentHeight = fallbackVirtualItems.at(-1)?.end ?? 0;
    const lastRow = virtualRows.at(-1);
    const lastVirtualItem = visibleVirtualItems.find(
      (virtualItem) => virtualItem.index === virtualRows.length - 1,
    );
    const measuredLastRowBottom = getMeasuredLastRowBottom({
      heightCache,
      lastVirtualItem,
      lastRow,
      leadingStickySpacerHeight,
      listScrollMargin,
    });
    const virtualContentHeight = getVirtualContentHeight({
      fallbackContentHeight,
      leadingStickySpacerHeight,
      measuredContentBottom,
      measuredLastRowBottom,
      virtualizerTotalSize: rowVirtualizer.getTotalSize(),
    });

    // ── Scroll anchor: capture/restore for jank-free scroll preservation ──
    const scrollAnchorRef = useRef<MessageListScrollAnchor | null>(null);

    const captureVisibleAnchor = useCallback(() => {
      const viewport = scrollRef.current;
      const container = itemContainerRef.current;
      if (!viewport || !container) return null;

      const vpRect = viewport.getBoundingClientRect();
      const rows = container.querySelectorAll<HTMLElement>('[data-virtual-row-key]');
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom > vpRect.top) {
          return {
            key: row.dataset.virtualRowKey!,
            offsetFromViewportTop: rect.top - vpRect.top,
          };
        }
      }
      return null;
    }, [scrollRef]);

    const captureScrollAnchor = useCallback(() => {
      scrollAnchorRef.current = captureVisibleAnchor();
    }, [captureVisibleAnchor]);

    const restoreScrollAnchor = useCallback(
      (providedAnchor?: MessageListScrollAnchor) => {
        const viewport = scrollRef.current;
        const container = itemContainerRef.current;
        const anchor = providedAnchor ?? scrollAnchorRef.current;
        if (!viewport || !container || !anchor) return false;

        const applyDrift = () => {
          const el = container.querySelector<HTMLElement>(
            `[data-virtual-row-key="${CSS.escape(anchor.key)}"]`,
          );
          if (!el) return false;
          const vpRect = viewport.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          const currentOffset = rect.top - vpRect.top;
          const drift = currentOffset - anchor.offsetFromViewportTop;
          viewport.scrollTop += drift;
          return true;
        };

        if (applyDrift()) {
          if (!providedAnchor) scrollAnchorRef.current = null;
          return true;
        }

        const index = rowKeyIndexMap.get(anchor.key);
        if (index === undefined) {
          if (!providedAnchor) scrollAnchorRef.current = null;
          return false;
        }
        const offsetForIndex = rowVirtualizer.getOffsetForIndex(index, 'start')?.[0];
        if (isNumber(offsetForIndex)) {
          rowVirtualizer.scrollToOffset(
            Math.max(0, offsetForIndex + leadingStickySpacerHeight - anchor.offsetFromViewportTop),
            { align: 'start' },
          );
        } else {
          rowVirtualizer.scrollToIndex(index, { align: 'start' });
        }
        requestAnimationFrame(() => {
          applyDrift();
          if (!providedAnchor) scrollAnchorRef.current = null;
        });
        return true;
      },
      [leadingStickySpacerHeight, rowKeyIndexMap, rowVirtualizer, scrollRef],
    );

    // Text estimates change once pretext has prepared the texts. Apply them in
    // one commit and keep the row at the top of the viewport where it is. A
    // render is enough: the virtualizer reads `estimateSize` again for every
    // unmeasured row whenever `getItemKey` is a new function.
    const [, renderWithNewEstimates] = useReducer((count: number) => count + 1, 0);
    usePretextWarmup(groupedItems, fontConfig, () => {
      const anchor = captureVisibleAnchor();
      rowEstimateCache.clear();
      flushSync(renderWithNewEstimates);
      if (anchor) restoreScrollAnchor(anchor);
    });

    const stickyScrollOffset =
      rowVirtualizer.scrollOffset ?? scrollRef.current?.scrollTop ?? listScrollMargin;
    // A response can grow beyond its cached virtual size before the
    // virtualizer catches up. If the real scroll offset is already past every
    // estimated end, the furthest mounted row is the best available owner;
    // falling back to the first row incorrectly treats the old user card as
    // visible and suppresses its sticky copy.
    const firstVisibleVirtualItem =
      visibleVirtualItems.find((virtualItem) => virtualItem.end > stickyScrollOffset) ??
      visibleVirtualItems.at(-1);
    const firstVisibleRow = firstVisibleVirtualItem
      ? virtualRows[firstVisibleVirtualItem.index]
      : undefined;
    const candidateHiddenSectionUserItem = useMemo(() => {
      if (!firstVisibleRow || !firstVisibleVirtualItem) return null;
      if (firstVisibleRow.type !== 'item') return firstVisibleRow.userItem;
      if (firstVisibleRow.item.type === 'message' && isUserCardMessage(firstVisibleRow.item.msg)) {
        // The real user card is still the first visible row. Showing the sticky
        // copy here creates a duplicate until the virtualizer catches up.
        return null;
      }
      return (
        findNearestPrecedingUserMessageItem(groupedItems, firstVisibleRow.itemIndex) ??
        leadingUserItem
      );
    }, [firstVisibleRow, firstVisibleVirtualItem, groupedItems, leadingUserItem]);
    const [visibleMountedSectionUserId, setVisibleMountedSectionUserId] = useState<string | null>(
      null,
    );

    const updateMountedSectionVisibility = useCallback(() => {
      const candidateId = candidateHiddenSectionUserItem?.msg.id;
      if (!candidateId) {
        setVisibleMountedSectionUserId((prev) => (prev === null ? prev : null));
        return;
      }

      const viewport = scrollRef.current;
      const container = itemContainerRef.current;
      if (!viewport || !container) {
        setVisibleMountedSectionUserId((prev) => (prev === null ? prev : null));
        return;
      }

      const section = container.querySelector<HTMLElement>(
        `[data-section-msg-id="${CSS.escape(candidateId)}"]`,
      );
      if (!section) {
        setVisibleMountedSectionUserId((prev) => (prev === null ? prev : null));
        return;
      }

      const viewportRect = viewport.getBoundingClientRect();
      const sectionRect = section.getBoundingClientRect();
      const isVisible =
        sectionRect.bottom > viewportRect.top + STICKY_SECTION_VISIBILITY_EPSILON_PX &&
        sectionRect.top < viewportRect.bottom - STICKY_SECTION_VISIBILITY_EPSILON_PX;
      const next = isVisible ? candidateId : null;
      setVisibleMountedSectionUserId((prev) => (prev === next ? prev : next));
    }, [candidateHiddenSectionUserItem?.msg.id, scrollRef]);

    useLayoutEffect(() => {
      updateMountedSectionVisibility();
    }, [stickyScrollOffset, updateMountedSectionVisibility]);

    const hiddenSectionUserItem =
      candidateHiddenSectionUserItem &&
      visibleMountedSectionUserId !== candidateHiddenSectionUserItem.msg.id
        ? candidateHiddenSectionUserItem
        : null;

    // Dock/undock must animate instead of popping: the copy stays mounted
    // (hidden) while its real card is on screen so the CSS transition can play
    // in both directions. `stickyEnterReady` starts each candidate undocked
    // for one frame so a copy that mounts directly in the docked state (e.g.
    // section handoff) still slides in instead of appearing fully formed.
    const candidateSectionUserId = candidateHiddenSectionUserItem?.msg.id ?? null;
    const [stickyEnterReady, setStickyEnterReady] = useState(false);
    useLayoutEffect(() => {
      setStickyEnterReady(false);
      if (!candidateSectionUserId) return;
      const rafId = requestAnimationFrame(() => setStickyEnterReady(true));
      return () => cancelAnimationFrame(rafId);
    }, [candidateSectionUserId]);
    const isStickyDocked = hiddenSectionUserItem !== null && stickyEnterReady;

    const [stickyContentHeight, setStickyContentHeight] = useState(0);
    useLayoutEffect(() => {
      const el = stickySectionContentRef.current;
      if (!el) {
        setStickyContentHeight((prev) => (prev === 0 ? prev : 0));
        return;
      }
      const measure = () => {
        const next = el.getBoundingClientRect().height;
        setStickyContentHeight((prev) => (Math.abs(prev - next) > 1 ? next : prev));
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [candidateSectionUserId]);

    // Smooth section handoff: as the next section's user card scrolls up to
    // meet the docked sticky copy, push the copy out of the viewport instead
    // of letting the incoming card slide underneath it and swap with a pop.
    // The push must be applied imperatively on every scroll frame: the
    // virtualizer only re-renders React when the visible row range changes
    // (roughly once per row boundary), so a render-driven transform moves in
    // visible row-sized steps instead of tracking the incoming card.
    const stickyPushBaseRef = useRef<number | null>(null);
    let stickyPushBase: number | null = null;
    if (hiddenSectionUserItem && firstVisibleVirtualItem && stickyContentHeight > 0) {
      const nextUserRowIndex = userRowVirtualIndices.find(
        (index) => index >= firstVisibleVirtualItem.index,
      );
      if (nextUserRowIndex !== undefined) {
        const nextUserRowStart =
          visibleVirtualItems.find((item) => item.index === nextUserRowIndex)?.start ??
          rowVirtualizer.getOffsetForIndex(nextUserRowIndex, 'start')?.[0];
        if (isNumber(nextUserRowStart)) {
          stickyPushBase = nextUserRowStart + leadingStickySpacerHeight - stickyContentHeight;
        }
      }
    }
    useLayoutEffect(() => {
      stickyPushBaseRef.current = stickyPushBase;
    }, [stickyPushBase]);

    const applyStickyPush = useStableCallback(() => {
      const el = stickySectionContentRef.current;
      if (!el) return;
      const base = stickyPushBaseRef.current;
      if (base === null) {
        el.style.transform = '';
        return;
      }
      const scrollOffset =
        rowVirtualizer.scrollOffset ?? scrollRef.current?.scrollTop ?? listScrollMargin;
      const push = Math.min(0, Math.round(base - scrollOffset));
      el.style.transform = push < 0 ? `translateY(${push}px)` : '';
    });

    const handleViewportScroll = useStableCallback(() => {
      scrollTopAtLastScrollEventRef.current = scrollRef.current?.scrollTop ?? null;
      applyStickyPush();
      updateMountedSectionVisibility();
    });

    // Re-apply after every commit — the push inputs (row offsets, sticky
    // height) and the sticky copy element itself can change on any render.
    // The scroll subscription is also re-checked here because scrollRef is
    // populated by the parent after this component's first layout effects run.
    const subscribedViewportRef = useRef<HTMLElement | null>(null);
    useLayoutEffect(() => {
      applyStickyPush();
      const viewport = scrollRef.current;
      if (subscribedViewportRef.current === viewport) return;
      subscribedViewportRef.current?.removeEventListener('scroll', handleViewportScroll);
      subscribedViewportRef.current = viewport;
      scrollTopAtLastScrollEventRef.current = viewport?.scrollTop ?? null;
      viewport?.addEventListener('scroll', handleViewportScroll, { passive: true });

      return () => {
        viewport?.removeEventListener('scroll', handleViewportScroll);
        if (subscribedViewportRef.current === viewport) {
          subscribedViewportRef.current = null;
        }
      };
    });

    useLayoutEffect(() => {
      if (!shouldReserveLeadingStickySpaceValue) {
        setMeasuredLeadingStickyHeight((prev) => (prev === 0 ? prev : 0));
        return;
      }

      const el = stickySectionContentRef.current;
      if (!el) return;

      const measure = () => {
        const next = el.getBoundingClientRect().height + VIRTUAL_ROW_GAP_PX;
        setMeasuredLeadingStickyHeight((prev) => (Math.abs(prev - next) > 1 ? next : prev));
      };

      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [shouldReserveLeadingStickySpaceValue, candidateSectionUserId]);

    useImperativeHandle(
      ref,
      () => ({
        expandToItem: (id: string) => {
          const index = itemIndexMap.get(id);
          if (index !== undefined) {
            rowVirtualizer.scrollToIndex(index, { align: 'center' });
          }
        },
        hasHiddenItems: () => (rowVirtualizer.getVirtualItems()[0]?.index ?? 0) > 0,
        remeasure: resetAndMeasureMountedRows,
        captureScrollAnchor,
        restoreScrollAnchor,
        captureVisibleAnchor,
      }),
      [
        itemIndexMap,
        rowVirtualizer,
        captureScrollAnchor,
        restoreScrollAnchor,
        captureVisibleAnchor,
        resetAndMeasureMountedRows,
      ],
    );

    const measureVirtualRowElement = useCallback(
      (element: HTMLElement | null) => {
        if (!element) return;
        rowVirtualizer.measureElement(element);
        updateMountedSectionVisibility();
      },
      [rowVirtualizer, updateMountedSectionVisibility],
    );

    const scrollToUserMessagePosition = useCallback(
      (msgId: string) => {
        const viewport = scrollRef.current;
        if (!viewport) return;

        const scrollToMountedSection = () => {
          const section = viewport.querySelector(`[data-section-msg-id="${msgId}"]`);
          if (!section) return false;

          const viewportRect = viewport.getBoundingClientRect();
          const sectionRect = section.getBoundingClientRect();
          // Bring the real card's top to the top of the viewport.
          const desiredTop = viewport.scrollTop + (sectionRect.top - viewportRect.top);

          // …but never scroll past the point where the real message content
          // (everything except the sticky bottom prompt dock) still reaches the
          // viewport bottom. Otherwise a short final section gets yanked all the
          // way up, exposing the empty area above the pinned prompt input.
          const content = itemContainerRef.current?.parentElement;
          const maxUsefulTop = content
            ? viewport.scrollTop + (content.getBoundingClientRect().bottom - viewportRect.bottom)
            : desiredTop;

          viewport.scrollTo({
            top: Math.max(0, Math.min(desiredTop, maxUsefulTop)),
            behavior: 'smooth',
          });
          return true;
        };

        if (scrollToMountedSection()) return;

        const index = itemIndexMap.get(msgId);
        if (index === undefined) return;

        rowVirtualizer.scrollToIndex(index, { align: 'start' });
        requestAnimationFrame(scrollToMountedSection);
      },
      [itemIndexMap, rowVirtualizer, scrollRef],
    );

    return (
      <PendingToolCallsContext.Provider value={pendingToolCalls}>
        <div
          ref={itemContainerRef}
          className="relative isolate h-[var(--message-list-height)] w-full [overflow-anchor:none]"
          style={{ '--message-list-height': `${virtualContentHeight}px` }}
        >
          {candidateHiddenSectionUserItem ? (
            <div
              key={candidateHiddenSectionUserItem.msg.id}
              data-testid="sticky-section-context"
              className="pointer-events-none sticky top-0 z-50 h-0"
            >
              <div
                ref={stickySectionContentRef}
                data-testid="sticky-section-content"
                className="relative z-50 will-change-transform"
              >
                {/* Opaque above the card so rows scroll under it. Below the card it
                  ends at the card's edge; the footer and the band under it only
                  open on hover / focus / an open menu, so the floating card does
                  not cut the rows with an empty strip. */}
                <div
                  data-testid="sticky-section-card"
                  data-docked={isStickyDocked ? 'true' : 'false'}
                  className={cn(
                    'bg-background pt-1 md:pt-3',
                    'hover:pb-3 focus-within:pb-3 has-[[data-state=open]]:pb-3',
                    'transition-[opacity,transform] duration-200 ease-out',
                    isStickyDocked
                      ? 'pointer-events-auto translate-y-0 opacity-100'
                      : 'pointer-events-none -translate-y-2 opacity-0',
                  )}
                >
                  <UserMessageRenderer
                    item={candidateHiddenSectionUserItem}
                    includeItemKey={false}
                    includeUserObserver={false}
                    collapsedFooter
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
              </div>
            </div>
          ) : null}
          {visibleVirtualItems.map((virtualItem) => {
            const row = virtualRows[virtualItem.index];
            if (!row) return null;

            return (
              <div
                ref={measureVirtualRowElement}
                data-index={virtualItem.index}
                data-virtual-row-key={row.key}
                data-row-offset={virtualItem.start - listScrollMargin + leadingStickySpacerHeight}
                {...(isUserRow(row) ? { 'data-section-msg-id': row.item.msg.id } : {})}
                data-turn-section={getRowSectionId(row)}
                key={virtualItem.key}
                className={cn(
                  'absolute top-0 left-0 z-0 w-full [overflow-anchor:none]',
                  '[transform:translateY(var(--message-row-offset))]',
                  // A user card's hover footer hangs below its row; lift the row so
                  // the next one (e.g. a stop card pulled up by -mt-3) can't cover it.
                  isUserRow(row) && 'hover:z-10 focus-within:z-10 has-[[data-state=open]]:z-10',
                )}
                style={{
                  '--message-row-offset': `${
                    virtualItem.start - listScrollMargin + leadingStickySpacerHeight
                  }px`,
                }}
              >
                {/* Cover the virtualizer gap without changing the measured row height. */}
                {getRowSectionId(row) &&
                virtualRows[virtualItem.index + 1] &&
                getRowSectionId(row) === getRowSectionId(virtualRows[virtualItem.index + 1]) ? (
                  <div
                    aria-hidden="true"
                    data-turn-hover-gap=""
                    // h-4 = VIRTUAL_ROW_GAP_PX (16px).
                    className="absolute top-full left-0 h-4 w-full"
                  />
                ) : null}
                <VirtualRowContent
                  row={row}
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
              </div>
            );
          })}
        </div>
      </PendingToolCallsContext.Provider>
    );
  },
  messageListAreEqual,
);
