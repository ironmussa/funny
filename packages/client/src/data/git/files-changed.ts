import type { DataLayer } from '../data-layer';
import { checkoutMayHaveChanged, viewCheckoutKey, type GitView } from './ask';

/**
 * The files of a checkout changed because of an action made here: the views
 * that hold their diffs load them again at once. A change made elsewhere (an
 * agent, a terminal) comes with the runner's events, which wait for more.
 */

const listeners = new Set<(checkout: string) => void>();

export function filesChanged(view: GitView, layer: DataLayer): void {
  checkoutMayHaveChanged(view, layer);
  const checkout = viewCheckoutKey(view, layer);
  for (const listener of listeners) listener(checkout);
}

export function subscribeFilesChanged(view: GitView, onChange: () => void): () => void {
  const listener = (checkout: string) => {
    if (checkout === viewCheckoutKey(view)) onChange();
  };
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
