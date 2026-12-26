import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import { useEffect, type RefObject } from 'react';

import { PROJECT_DRAG_TYPE } from './use-project-reorder';

interface Options {
  threadsScrollRef: RefObject<HTMLDivElement | null>;
}

/**
 * Auto-scrolls the thread list's Activity pane while a thread or a project is
 * dragged near its edges (threads are dragged into grid cells, projects to
 * another place in the list).
 */
export function useSidebarDragDrop({ threadsScrollRef }: Options) {
  useEffect(() => {
    const el = threadsScrollRef.current;
    if (!el) return;
    let cleanup: (() => void) | undefined;

    const sync = () => {
      const scrollable = el.scrollHeight > el.clientHeight;
      if (scrollable && !cleanup) {
        cleanup = autoScrollForElements({
          element: el,
          canScroll: ({ source }) =>
            source.data.type === 'grid-thread' || source.data.type === PROJECT_DRAG_TYPE,
        });
      } else if (!scrollable && cleanup) {
        cleanup();
        cleanup = undefined;
      }
    };

    const ro = new ResizeObserver(sync);
    sync();
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    // Disconnected by the effect cleanup below.
    // react-doctor-disable-next-line effect-observer-needs-disconnect
    const mo = new MutationObserver(() => {
      for (const c of Array.from(el.children)) ro.observe(c);
      sync();
    });
    mo.observe(el, { childList: true, subtree: true });

    return () => {
      ro.disconnect();
      mo.disconnect();
      cleanup?.();
    };
  }, [threadsScrollRef]);
}
