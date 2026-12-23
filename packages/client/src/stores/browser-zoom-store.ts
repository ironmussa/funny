import { create } from 'zustand';

/**
 * How much the Browser panel enlarges a streamed page's picture: 1 fits the
 * page in the panel. It only changes what the user sees: the page keeps its
 * viewport, so its layout and what the agent does are the same at any zoom.
 */
export const MIN_BROWSER_ZOOM = 1;
/** On a narrow panel this is past the page's own size, where the picture has no more detail. */
export const MAX_BROWSER_ZOOM = 5;
/** One press of a zoom button. */
export const BROWSER_ZOOM_STEP = 1.25;

interface BrowserZoomState {
  zoom: number;
  zoomBy: (factor: number) => void;
  /** Back to the whole page in the panel. */
  resetZoom: () => void;
}

function zoomedBy(zoom: number, factor: number): number {
  const next = Math.min(MAX_BROWSER_ZOOM, Math.max(MIN_BROWSER_ZOOM, zoom * factor));
  // Zooming out by the same steps must land on "fit", not on 1.0000000002.
  // Only when zooming out: a trackpad pinch starts with steps this small.
  return factor < 1 && next < 1.01 ? MIN_BROWSER_ZOOM : next;
}

export const useBrowserZoomStore = create<BrowserZoomState>()((set) => ({
  zoom: MIN_BROWSER_ZOOM,
  zoomBy: (factor) => set((state) => ({ zoom: zoomedBy(state.zoom, factor) })),
  resetZoom: () => set({ zoom: MIN_BROWSER_ZOOM }),
}));
