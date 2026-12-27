import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, useEffect } from 'react';

interface ScrollOffsets {
  top: number;
  left: number;
}

/**
 * Keeps the scroll positions of everything in the layout when dockview changes
 * its structure.
 *
 * Splitting a group takes its element out of the page and puts it back inside
 * a new branch, and closing the last panel beside it does it again. The browser
 * resets every scroller in a detached element to 0 and tells nobody: the first
 * terminal of a page left every conversation of the grid at the top, over the
 * space of rows it had not mounted, so blank until the user scrolled. Putting
 * the offset back also fires the scroll event the lists listen to.
 */
function keepScrollPositions(api: DockviewApi): () => void {
  // Only what has scrolled can lose its position. Asking every element would
  // lay out the grid columns whose rendering is skipped. Weak: a closed
  // thread's viewport must not live on here.
  const seen = new WeakSet<Element>();
  const scrollers = new Set<WeakRef<Element>>();
  const onScroll = ({ target }: Event) => {
    if (!(target instanceof Element) || seen.has(target)) return;
    seen.add(target);
    scrollers.add(new WeakRef(target));
  };
  // A scroll event does not bubble, but it is captured.
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });

  let saved = new Map<Element, ScrollOffsets>();
  const willMutate = api.onWillMutateLayout(() => {
    saved = new Map();
    for (const ref of scrollers) {
      const el = ref.deref();
      if (!el) scrollers.delete(ref);
      else if (el.isConnected && (el.scrollTop !== 0 || el.scrollLeft !== 0)) {
        saved.set(el, { top: el.scrollTop, left: el.scrollLeft });
      }
    }
  });
  const didMutate = api.onDidMutateLayout(() => {
    for (const [el, { top, left }] of saved) {
      // One that still has an offset was not detached, or moved since.
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) continue;
      el.scrollTop = top;
      el.scrollLeft = left;
    }
    saved = new Map();
  });

  return () => {
    document.removeEventListener('scroll', onScroll, { capture: true });
    willMutate.dispose();
    didMutate.dispose();
  };
}

/** {@link keepScrollPositions} for the layout's lifetime. */
export function useKeepScrollPositions(apiRef: MutableRefObject<DockviewApi | null>): void {
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    return keepScrollPositions(api);
  }, [apiRef]);
}
