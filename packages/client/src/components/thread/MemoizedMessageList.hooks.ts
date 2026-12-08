import type { ThreadEvent } from '@funny/shared';
import type { Virtualizer } from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';

import { useFactoryTimelineCards } from '@/hooks/use-factory-timeline-cards';
import {
  ensurePretextLoaded,
  getCachedPrepared,
  makeProseFont,
  prepareBatch,
} from '@/hooks/use-pretext';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { analyzeMarkdown } from '@/lib/markdown-to-plaintext';
import { parseReferencedFiles } from '@/lib/parse-referenced-files';
import { buildGroupedRenderItems, type RenderItem } from '@/lib/render-items';
import {
  useSettingsStore,
  PROSE_FONT_SIZE_PX,
  PROSE_LINE_HEIGHT_PX,
  CODE_LINE_HEIGHT_PX,
  type FontSize,
} from '@/stores/settings-store';
import type { CompactionEvent } from '@/stores/thread-store';

import type { FontConfig } from './MemoizedMessageList.measurement';

/** What `useListFontConfig` returns. */
interface ListFontConfig {
  fontSize: FontSize;
  fontConfig: FontConfig;
}

/** The user's font size and the fonts a message list measures text with. */
export function useListFontConfig(): ListFontConfig {
  const fontSize = useSettingsStore((s) => s.fontSize);
  const fontConfig = useMemo<FontConfig>(
    () => ({
      proseFont: makeProseFont(PROSE_FONT_SIZE_PX[fontSize]),
      proseLineHeight: PROSE_LINE_HEIGHT_PX[fontSize],
      codeLineHeight: CODE_LINE_HEIGHT_PX[fontSize],
    }),
    [fontSize],
  );
  return { fontSize, fontConfig };
}

/**
 * The list's render items; the thread status decides whether its latest stop
 * gets a row. A factory thread's run cards (proof, failure) sit among them by
 * time.
 */
export function useGroupedRenderItems(
  messages: any[],
  threadEvents: ThreadEvent[] | undefined,
  compactionEvents: CompactionEvent[] | undefined,
  threadStatus: string | undefined,
  threadId: string | undefined,
): RenderItem[] {
  const factoryCards = useFactoryTimelineCards(threadId, threadStatus === 'running');
  return useMemo(
    () =>
      buildGroupedRenderItems(messages, threadEvents, compactionEvents, threadStatus, factoryCards),
    [messages, threadEvents, compactionEvents, threadStatus, factoryCards],
  );
}

export function useListScrollMargin(
  scrollRef: RefObject<HTMLElement | null>,
  itemContainerRef: RefObject<HTMLElement | null>,
) {
  const [listScrollMargin, setListScrollMargin] = useState(0);

  const measureListScrollMargin = useCallback(() => {
    const viewport = scrollRef.current;
    const container = itemContainerRef.current;
    if (!viewport || !container) return 0;

    const viewportRect = viewport.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    return Math.max(0, Math.round(containerRect.top - viewportRect.top + viewport.scrollTop));
  }, [itemContainerRef, scrollRef]);

  const updateListScrollMargin = useCallback(() => {
    const next = measureListScrollMargin();
    setListScrollMargin((prev) => (Math.abs(prev - next) > 1 ? next : prev));
  }, [measureListScrollMargin]);
  const updateListScrollMarginEvent = useStableCallback(updateListScrollMargin);

  // Measures the DOM before paint; the effect event keeps the measurement out
  // of the effect body, and the ref objects never change, so it runs on mount.
  useLayoutEffect(() => {
    updateListScrollMarginEvent();
  }, [updateListScrollMarginEvent]);

  useEffect(() => {
    const viewport = scrollRef.current;
    const container = itemContainerRef.current;
    const contentStack = container?.parentElement?.parentElement;
    if (!viewport || !container) return;

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        updateListScrollMarginEvent();
      });
    };

    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(viewport);
    ro.observe(container);
    if (container.parentElement) ro.observe(container.parentElement);
    if (contentStack) ro.observe(contentStack);

    const mo = new MutationObserver(scheduleUpdate);
    if (contentStack) {
      mo.observe(contentStack, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    }

    viewport.addEventListener('scroll', scheduleUpdate, { passive: true });
    scheduleUpdate();

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      viewport.removeEventListener('scroll', scheduleUpdate);
    };
  }, [itemContainerRef, scrollRef, updateListScrollMarginEvent]);

  return listScrollMargin;
}

const CONTAINER_WIDTH_RESIZE_DEBOUNCE_MS = 120;

export function useContainerWidth(itemContainerRef: RefObject<HTMLElement | null>) {
  const [containerWidth, setContainerWidth] = useState(0);

  useLayoutEffect(() => {
    const el = itemContainerRef.current;
    if (!el) return;
    let lastWidth = Math.round(el.clientWidth);
    setContainerWidth(lastWidth);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextWidth = Math.round(entry.contentRect.width);
      if (nextWidth === lastWidth) return;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      // Apply the first non-zero measurement immediately (e.g. after mounting
      // hidden), then debounce subsequent resizes so animated pane toggles and
      // sash drags do not invalidate pretext/height caches on every frame.
      if (lastWidth === 0 && nextWidth > 0) {
        lastWidth = nextWidth;
        setContainerWidth(nextWidth);
        return;
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        lastWidth = nextWidth;
        setContainerWidth(nextWidth);
      }, CONTAINER_WIDTH_RESIZE_DEBOUNCE_MS);
    });
    ro.observe(el);
    return () => {
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      ro.disconnect();
    };
  }, [itemContainerRef]);

  return containerWidth;
}

/** True when a browser API (e.g. `requestIdleCallback`) exists as a function in this engine. */
function isCallable(value: unknown): value is (...args: never[]) => void {
  return typeof value === 'function';
}

/** A message whose text a warmup pass still has to prepare. */
interface PendingWarmup {
  id: string;
  content: string;
  text: string;
}

/** The message contents a list has already prepared, for one font. */
interface WarmedMessages {
  font: string;
  contentById: Map<string, string>;
}

/**
 * The messages of `groupedItems` whose current content was not prepared yet.
 * Forgets the messages that left the list.
 */
function collectPendingWarmups(
  groupedItems: RenderItem[],
  warmed: WarmedMessages,
): PendingWarmup[] {
  const pending: PendingWarmup[] = [];
  const present = new Set<string>();
  for (const item of groupedItems) {
    if (item.type !== 'message' || !item.msg.content) continue;
    const id: string = item.msg.id;
    const content: string = item.msg.content;
    present.add(id);
    if (warmed.contentById.get(id) === content) continue;

    const text =
      item.msg.role === 'user'
        ? parseReferencedFiles(content).inlineContent.trim()
        : analyzeMarkdown(content.trim(), id).plainText;
    if (!text || getCachedPrepared(text, warmed.font)) {
      warmed.contentById.set(id, content);
      continue;
    }
    pending.push({ id, content, text });
  }
  for (const id of warmed.contentById.keys()) {
    if (!present.has(id)) warmed.contentById.delete(id);
  }
  return pending;
}

/**
 * Prepares the list's texts for pretext in idle time. `onPrepared` runs after
 * a batch that prepared at least one text, which is when a text estimate can
 * change.
 *
 * Each message content is prepared once per list. The prepare cache is shared
 * and bounded, so a pass that asked the cache instead prepared again every text
 * another list had pushed out: with several long threads side by side (the
 * grid) every streamed event started such a pass in every column, and none was
 * ever stopped. A pass is now aborted when a newer one replaces it, and
 * `enabled: false` skips the work for a list that does not use the estimates.
 */
export function usePretextWarmup(
  groupedItems: RenderItem[],
  fontConfig: FontConfig,
  onPrepared?: () => void,
  enabled = true,
) {
  const notifyPrepared = useStableCallback(() => onPrepared?.());
  const warmedRef = useRef<WarmedMessages | null>(null);

  // The effect cleanup cancels the idle callback or fallback timeout and aborts the running batch.
  // react-doctor-disable-next-line effect-needs-cleanup
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const abort = new AbortController();
    const { proseFont } = fontConfig;

    const runPrepare = () => {
      if (cancelled) return;
      ensurePretextLoaded().then(() => {
        if (cancelled) return;

        if (warmedRef.current?.font !== proseFont) {
          warmedRef.current = { font: proseFont, contentById: new Map() };
        }
        const warmed = warmedRef.current;
        const pending = collectPendingWarmups(groupedItems, warmed);
        if (pending.length === 0) return;

        void prepareBatch(
          pending.map((p) => p.text),
          proseFont,
          { signal: abort.signal, ownerIds: pending.map((p) => p.id) },
        ).then((prepared) => {
          // The batch prepares in order: an aborted one leaves its tail to the next pass.
          for (const done of pending.slice(0, prepared)) {
            warmed.contentById.set(done.id, done.content);
          }
          // Not gated on `cancelled`: a newer run finds these texts already
          // prepared and would never report them.
          if (prepared > 0) notifyPrepared();
        });
      });
    };

    // Defer off the thread-switch commit so pretext layout work does not
    // extend INP on the click that mounted this list.
    const idleId = isCallable(globalThis.requestIdleCallback)
      ? requestIdleCallback(runPrepare, { timeout: 2000 })
      : window.setTimeout(runPrepare, 0);

    return () => {
      cancelled = true;
      abort.abort();
      if (isCallable(globalThis.cancelIdleCallback)) {
        cancelIdleCallback(idleId);
      } else {
        clearTimeout(idleId);
      }
    };
  }, [groupedItems, fontConfig, notifyPrepared, enabled]);
}

/** Sync renders allowed per frame before falling back to React's own schedule. */
const MAX_SYNC_RENDERS_PER_FRAME = 8;

/**
 * Returns the virtualizer's `onChange`. When the virtualizer measures a row
 * above the viewport it moves the scroll position at once, inside its
 * ResizeObserver callback, but the rows only move on the next React commit.
 * React schedules that commit as a task, so the browser painted one frame with
 * the scroll moved and the rows not: the content was shown displaced by the
 * row's estimate error, then put back. Rendering in a microtask puts the commit
 * before that paint.
 *
 * `scrollTopAtLastScrollEventRef` tells a moved scroll position from a row that
 * only resized: a position no scroll event has reported yet was set by code.
 */
export function useSyncRenderOnScrollCorrection(
  scrollRef: RefObject<HTMLElement | null>,
  scrollTopAtLastScrollEventRef: RefObject<number | null>,
) {
  const [, renderNow] = useReducer((count: number) => count + 1, 0);
  const scheduledRef = useRef(false);
  const rendersThisFrameRef = useRef(0);

  return useCallback(
    (_instance: Virtualizer<HTMLElement, HTMLElement>, isScrollNotification: boolean) => {
      // Scroll notifications keep React's schedule, so mounting rows never
      // blocks the scroll handler.
      if (isScrollNotification || scheduledRef.current) return;
      const viewport = scrollRef.current;
      if (!viewport || viewport.scrollTop === scrollTopAtLastScrollEventRef.current) return;

      scheduledRef.current = true;
      queueMicrotask(() => {
        scheduledRef.current = false;
        // A row whose size depends on the render would otherwise loop here
        // without ever yielding to the browser.
        if (rendersThisFrameRef.current >= MAX_SYNC_RENDERS_PER_FRAME) return;
        if (rendersThisFrameRef.current === 0) {
          requestAnimationFrame(() => {
            rendersThisFrameRef.current = 0;
          });
        }
        rendersThisFrameRef.current += 1;
        flushSync(renderNow);
      });
    },
    [scrollRef, scrollTopAtLastScrollEventRef],
  );
}
