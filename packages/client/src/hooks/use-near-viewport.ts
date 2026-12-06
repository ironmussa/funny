import { useEffect, useRef, useState, type RefObject } from 'react';

/** How far outside the visible area an element already counts as near. */
const NEAR_MARGIN = '600px';

/**
 * True once the element of the returned ref has come near the visible area,
 * and from then on. For work that only matters when the element is seen (a
 * request, a heavy render): a long transcript mounts every card at once, the
 * ones far above the fold included.
 *
 * Where the browser cannot tell (no `IntersectionObserver`), it is true at once.
 */
export function useNearViewport<T extends HTMLElement>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    const element = ref.current;
    if (near || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      // `rootMargin` grows the window, `scrollMargin` the scroll containers
      // between the element and it (a thread's transcript scrolls in its own).
      { rootMargin: NEAR_MARGIN, scrollMargin: NEAR_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);

  return [ref, near];
}
