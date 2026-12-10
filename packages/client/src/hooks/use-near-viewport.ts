import { useEffect, useState } from 'react';

/** How far outside the visible area an element already counts as near. */
const NEAR_MARGIN = '600px';

/**
 * True once the element of the returned ref has come near the visible area,
 * and from then on. For work that only matters when the element is seen (a
 * request, a heavy render): a long transcript mounts every card at once, the
 * ones far above the fold included.
 *
 * The ref is a callback ref, so the element is observed whenever it mounts, not
 * only on the first render: a progress block first renders a cached finished
 * run (no element) and the loading element only once its path changes to a new
 * run, and an effect run once at mount never observed it (a spinner stuck on
 * "Loading progress…" while on screen).
 *
 * Where the browser cannot tell (no `IntersectionObserver`), it is true at once.
 */
export function useNearViewport<T extends HTMLElement>(): [(element: T | null) => void, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');

  useEffect(() => {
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
  }, [element, near]);

  return [setElement, near];
}
