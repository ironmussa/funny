import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** The full-screen layers a phone opens over a thread. */
type MobileLayer = 'review' | 'diff';

/** The state of a layer's history entry: every open layer, outermost first. */
interface LayerState {
  mobileLayers?: MobileLayer[];
}

/**
 * Makes the phone's Back button close a full-screen layer instead of leaving
 * the page under it. An open layer has its own history entry, with the same URL
 * and its name in the entry's state: going back from it closes the layer, and
 * closing the layer another way goes back, so no entry is left behind.
 * An entry without its layer (a reload, a Forward) is stepped over.
 */
export function useBackClosesLayer(layer: MobileLayer, open: boolean, onClose: () => void): void {
  const location = useLocation();
  const navigate = useNavigate();
  const entry = useRef<'none' | 'pushed' | 'current'>('none');
  const leftKey = useRef<string | null>(null);

  useEffect(() => {
    // react-router types `location.state` as `any`; only this hook sets `mobileLayers`.
    const state: LayerState | null = location.state;
    const layers = state?.mobileLayers ?? [];
    if (layers.includes(layer)) {
      if (open) {
        entry.current = 'current';
        return;
      }
      entry.current = 'none';
      // Once per entry: the step back lands after this render.
      if (leftKey.current === location.key) return;
      leftKey.current = location.key;
      navigate(-1);
      return;
    }
    leftKey.current = null;
    if (!open) return;
    if (entry.current === 'none') {
      entry.current = 'pushed';
      navigate(
        { pathname: location.pathname, search: location.search },
        { state: { ...state, mobileLayers: [...layers, layer] } },
      );
    } else if (entry.current === 'current') {
      entry.current = 'none';
      onClose();
    }
  }, [layer, open, onClose, location, navigate]);
}
