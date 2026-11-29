import { useLayoutEffect, useState } from 'react';

export interface PanelInset {
  right: number;
  bottom: number;
}

type Box = Pick<DOMRect, 'right' | 'bottom'>;

/** Marks the app's center panel, the one {@link useCenterPanelInset} measures. */
export const CENTER_PANEL_ATTR = 'data-center-panel';

/** Marks the navigator column, which a board beside a thread covers. */
export const LEFT_PANEL_ATTR = 'data-left-panel';

/**
 * How far the center panel's right and bottom edges sit inside the container:
 * the room the right pane, the browser and the terminal take beside and below it.
 */
export function centerPanelInset(container: Box, center: Box): PanelInset {
  return {
    right: Math.max(0, Math.round(container.right - center.right)),
    bottom: Math.max(0, Math.round(container.bottom - center.bottom)),
  };
}

const NO_INSET: PanelInset = { right: 0, bottom: 0 };

/**
 * For a view drawn over the sidebar and the center (the factory queue, the
 * kanban board on their own route): how far it must stop short of its
 * container's right and bottom edges to leave the tool panels around the
 * center visible. Pass the returned callback as the overlay's `ref`; the
 * container is the overlay's parent, the target the element carrying
 * `attr` inside it ({@link CENTER_PANEL_ATTR} by default, or
 * {@link LEFT_PANEL_ATTR} to cover the navigator only).
 */
export function useCenterPanelInset(
  attr: string = CENTER_PANEL_ATTR,
): [(el: HTMLElement | null) => void, PanelInset] {
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  const [inset, setInset] = useState<PanelInset>(NO_INSET);
  // Both observers are disconnected in the cleanup; the early return creates none.
  // react-doctor-disable-next-line effect-needs-cleanup
  useLayoutEffect(() => {
    const container = overlay?.parentElement;
    if (!overlay || !container) return;
    // The center is looked up again on every change: dockview mounts it after
    // the overlay and may replace its element, and a ResizeObserver on an
    // element no longer in the page never fires again.
    let observedCenter: Element | null = null;
    const measure = () => {
      const center = container.querySelector(`[${attr}]`);
      if (center !== observedCenter) {
        if (observedCenter) resizes.unobserve(observedCenter);
        if (center) resizes.observe(center);
        observedCenter = center;
      }
      const next = center
        ? centerPanelInset(container.getBoundingClientRect(), center.getBoundingClientRect())
        : NO_INSET;
      setInset((prev) => (prev.right === next.right && prev.bottom === next.bottom ? prev : next));
    };
    const resizes = new ResizeObserver(measure);
    resizes.observe(container);
    // Changes inside the overlay (the board itself) cannot move the center.
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => !overlay.contains(record.target))) measure();
    });
    mutations.observe(container, { childList: true, subtree: true });
    measure();
    return () => {
      resizes.disconnect();
      mutations.disconnect();
    };
  }, [overlay, attr]);
  return [setOverlay, inset];
}
