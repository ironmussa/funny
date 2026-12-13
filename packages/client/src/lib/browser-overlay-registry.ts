import { useEffect, useId } from 'react';
import { create } from 'zustand';

interface BrowserOverlayRegistryState {
  covers: ReadonlySet<string>;
  addCover: (id: string) => void;
  removeCover: (id: string) => void;
  reset: () => void;
}

export const useBrowserOverlayRegistry = create<BrowserOverlayRegistryState>((set) => ({
  covers: new Set<string>(),
  addCover: (id) =>
    set((state) => {
      if (state.covers.has(id)) return state;
      const next = new Set(state.covers);
      next.add(id);
      return { covers: next };
    }),
  removeCover: (id) =>
    set((state) => {
      if (!state.covers.has(id)) return state;
      const next = new Set(state.covers);
      next.delete(id);
      return { covers: next };
    }),
  reset: () => set({ covers: new Set<string>() }),
}));

export function useHasBrowserOverlayCover(): boolean {
  return useBrowserOverlayRegistry((s) => s.covers.size > 0);
}

/**
 * Mark the native embedded browser view as covered while `active` is true,
 * triggering a still-frame capture + `setBounds(null)` so client overlays
 * (menus, dialogs, popovers, toasts, annotation tools) render above it.
 */
export function useBrowserOverlayCover(active = true): void {
  const id = useId();
  useEffect(() => {
    if (!active) return;
    const { addCover, removeCover } = useBrowserOverlayRegistry.getState();
    addCover(id);
    return () => removeCover(id);
  }, [active, id]);
}

/**
 * Mount inside any shadcn portal content wrapper so the native embedded tab
 * freezes and hides for the exact lifetime of the open portal.
 */
export function BrowserOverlayGuard(): null {
  useBrowserOverlayCover(true);
  return null;
}
