import { createContext, type RefObject } from 'react';

/** Called with whether the observed element is within the freeze margin of the viewport. */
type NearChange = (near: boolean) => void;

/** Starts observing `el`; the returned function stops it. */
export type ObserveNear = (el: Element, onChange: NearChange) => () => void;

/**
 * When present, the shared row renderer swaps live `MessageContent` for the
 * intersection-hydrated `FrozenMessage` (frozen viewer only). The virtual
 * viewer never provides this context, so its rendering is unchanged.
 *
 * `scrollRootRef` is the scroll viewport used as the IntersectionObserver root
 * so each message can tell when it is far enough offscreen to freeze.
 * `observeNear` is the one observer every message of the list shares.
 */
export interface FrozenViewerContextValue {
  scrollRootRef: RefObject<HTMLElement | null>;
  observeNear: ObserveNear;
}

export const FrozenViewerContext = createContext<FrozenViewerContextValue | null>(null);

// How far outside the viewport a message stays live before freezing. Generous
// so scrolling does not thrash the live<->frozen swap near the fold.
const FREEZE_MARGIN_PX = 1500;

/** How far outside its root an element still counts as near. */
type NearMargins = Pick<IntersectionObserverInit, 'rootMargin' | 'scrollMargin'>;

/**
 * One IntersectionObserver for any number of elements. A long thread mounts
 * every loaded message, so one observer per message meant hundreds of them on
 * the same root. The observer is created on the first `observe` (when the root
 * element exists) and dropped with the last one.
 */
export function createNearObserver(
  getRoot?: () => Element | null,
  margins: NearMargins = { rootMargin: `${FREEZE_MARGIN_PX}px 0px` },
): ObserveNear {
  const listeners = new Map<Element, NearChange>();
  let observer: IntersectionObserver | null = null;

  return (el, onChange) => {
    if (!observer) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
        },
        { root: getRoot?.() ?? null, ...margins },
      );
    }
    listeners.set(el, onChange);
    observer.observe(el);

    return () => {
      listeners.delete(el);
      observer?.unobserve(el);
      if (listeners.size === 0) {
        observer?.disconnect();
        observer = null;
      }
    };
  };
}
