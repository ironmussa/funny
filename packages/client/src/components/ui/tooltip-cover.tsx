import { createContext, type ReactNode, type RefObject, useCallback, useContext } from 'react';

type CoverRef = RefObject<HTMLElement | null>;

const TooltipCoverContext = createContext<CoverRef | null>(null);

/**
 * Tooltips of `children` pass behind `cover` when a scroll carries them there.
 * A tooltip is portaled to `<body>`, above everything, so without this one that
 * follows its trigger would slide over a bar stuck to the scroller's bottom.
 */
export function TooltipCoverScope({ cover, children }: { cover: CoverRef; children: ReactNode }) {
  return <TooltipCoverContext value={cover}>{children}</TooltipCoverContext>;
}

/** Cuts off the part of `positioner` that is below the top edge of `cover`. */
function clipBehind(positioner: HTMLElement, cover: HTMLElement | null) {
  const box = positioner.getBoundingClientRect();
  const edge = cover?.getBoundingClientRect();
  const beside = !edge || box.right <= edge.left || box.left >= edge.right;
  const hidden = beside ? 0 : box.bottom - edge.top;
  // The negative sides leave room for the popup's shadow.
  positioner.style.clipPath = hidden > 0 ? `inset(-1rem -1rem ${hidden}px -1rem)` : '';
}

/**
 * Ref for a tooltip's positioner, mounted only while the tooltip is open. It
 * clips on scroll only: a tooltip that opens over the cover stays readable.
 */
export function useTooltipCoverRef() {
  const cover = useContext(TooltipCoverContext);
  return useCallback(
    (positioner: HTMLElement | null) => {
      const view = positioner?.ownerDocument.defaultView;
      if (!positioner || !cover || !view) return;
      let frame = 0;
      const onScroll = () => {
        view.cancelAnimationFrame(frame);
        // The positioner moves right after the scroll event, before the next frame.
        frame = view.requestAnimationFrame(() => clipBehind(positioner, cover.current));
      };
      view.addEventListener('scroll', onScroll, { capture: true, passive: true });
      return () => {
        view.cancelAnimationFrame(frame);
        view.removeEventListener('scroll', onScroll, { capture: true });
      };
    },
    [cover],
  );
}
