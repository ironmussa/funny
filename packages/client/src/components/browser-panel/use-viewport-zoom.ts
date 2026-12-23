import { useEffect, useLayoutEffect, useRef } from 'react';

import { useBrowserZoomStore } from '@/stores/browser-zoom-store';

/** Wheel distance that doubles the zoom. A mouse notch is about 100, a pinch step a few. */
const WHEEL_DOUBLE_PX = 300;
/** A wheel that counts in lines (Firefox) instead of pixels. */
const WHEEL_LINE_PX = 40;

/** What a wheel turn multiplies the zoom by; up (a negative delta) enlarges. */
export function wheelZoomFactor(event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  const px = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
  return 2 ** (-px / WHEEL_DOUBLE_PX);
}

/**
 * Zooms the page's picture with Ctrl + wheel (or a trackpad pinch, which the
 * browser reports as one) and keeps the point under the pointer in place; from
 * the buttons, the center of what is shown.
 *
 * `scrollerRef` is the box that scrolls, `boxRef` the picture that grows in it.
 * `pageScrolls` says the page takes a plain wheel (the user drives it): the
 * panel then does not scroll as well. Otherwise a plain wheel moves the
 * enlarged picture, as in any scrolling box.
 */
export function useViewportZoom({
  zoom,
  enabled,
  pageScrolls,
}: {
  zoom: number;
  enabled: boolean;
  pageScrolls: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  /** The screen point to hold, and where in the picture it was before the zoom changed. */
  const anchorRef = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);

  // The store tells its listeners before React renders, so the picture still
  // has its old size here: the only moment to see what is under the point.
  useEffect(
    () =>
      useBrowserZoomStore.subscribe((state, previous) => {
        const scroller = scrollerRef.current;
        const box = boxRef.current;
        // Several steps before one render share the first measure.
        if (!scroller || !box || state.zoom === previous.zoom || anchorRef.current) return;
        const view = scroller.getBoundingClientRect();
        const rect = box.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const { x, y } = pointerRef.current ?? {
          x: view.left + view.width / 2,
          y: view.top + view.height / 2,
        };
        anchorRef.current = {
          x,
          y,
          fx: (x - rect.left) / rect.width,
          fy: (y - rect.top) / rect.height,
        };
      }),
    [],
  );

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const scroller = scrollerRef.current;
    const box = boxRef.current;
    if (!anchor || !scroller || !box) return;
    const rect = box.getBoundingClientRect();
    scroller.scrollLeft += rect.left + anchor.fx * rect.width - anchor.x;
    scroller.scrollTop += rect.top + anchor.fy * rect.height - anchor.y;
  }, [zoom]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !enabled) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        if (pageScrolls) event.preventDefault();
        return;
      }
      // The panel's zoom, not funny's own nor a scroll of the page.
      event.preventDefault();
      event.stopPropagation();
      pointerRef.current = { x: event.clientX, y: event.clientY };
      useBrowserZoomStore.getState().zoomBy(wheelZoomFactor(event));
      pointerRef.current = null;
    };
    // React's own wheel listeners are passive and cannot stop the scroll.
    scroller.addEventListener('wheel', onWheel, { passive: false }); // oxlint-disable-line react-doctor/client-passive-event-listeners -- intentional non-passive: it calls preventDefault
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [enabled, pageScrolls]);

  return { scrollerRef, boxRef };
}
