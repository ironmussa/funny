import { type RefObject, useEffect, useState } from 'react';

import { GRID_SCROLLER_ATTR } from './grid-cell-in-view';
import { OFFSCREEN_COLUMN_MARGIN_PX } from './use-grid-offscreen-columns';

/**
 * Whether the element has been on screen in the grid, or less than a column away
 * from it, at least once. It stays true when scrolled away.
 *
 * `now` makes it true at once. Without `IntersectionObserver` nothing can wait.
 */
export function useHasAppeared(ref: RefObject<HTMLElement | null>, now: boolean): boolean {
  const [appeared, setAppeared] = useState(now || typeof IntersectionObserver === 'undefined');
  // Adjusted during render: `now` may pass, what it made appear stays.
  if (now && !appeared) setAppeared(true);

  useEffect(() => {
    const element = ref.current;
    if (appeared || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setAppeared(true);
      },
      {
        root: element.closest(`[${GRID_SCROLLER_ATTR}]`),
        rootMargin: `0px ${OFFSCREEN_COLUMN_MARGIN_PX}px`,
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, appeared]);

  return appeared;
}
