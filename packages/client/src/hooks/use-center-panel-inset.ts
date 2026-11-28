import { useLayoutEffect, useState } from 'react';

export interface PanelInset {
  right: number;
  bottom: number;
}

type Box = Pick<DOMRect, 'right' | 'bottom'>;

/** Marks the app's center panel, the one {@link useCenterPanelInset} measures. */
export const CENTER_PANEL_ATTR = 'data-center-panel';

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
 * container is the overlay's parent, the center the element carrying
 * {@link CENTER_PANEL_ATTR} inside it.
 */
export function useCenterPanelInset(): [(el: HTMLElement | null) => void, PanelInset] {
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  const [inset, setInset] = useState<PanelInset>(NO_INSET);
  useLayoutEffect(() => {
    const container = overlay?.parentElement;
    const center = container?.querySelector(`[${CENTER_PANEL_ATTR}]`);
    if (!container || !center) return;
    const measure = () => {
      const next = centerPanelInset(
        container.getBoundingClientRect(),
        center.getBoundingClientRect(),
      );
      setInset((prev) => (prev.right === next.right && prev.bottom === next.bottom ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(center);
    return () => observer.disconnect();
  }, [overlay]);
  return [setOverlay, inset];
}
