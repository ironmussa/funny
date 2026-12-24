/**
 * How a grid column goes from "loading" to its conversation.
 *
 * The write that lands a thread always renders synchronously (Zustand), so a
 * conversation mounted by it held the page for the whole mount. The column
 * stays "loading" in that render and mounts the conversation in a deferred one,
 * which React does in slices: a click, a scroll or a keystroke goes in between.
 */
import { useDeferredValue, useEffect, useLayoutEffect, useState } from 'react';

import { afterPaint } from '@/lib/after-paint';

/**
 * How long the deferred mount may take. Urgent renders restart it, and columns
 * whose agents stream render several times a second: past this it is urgent too.
 */
export const MAX_ARRIVAL_WAIT_MS = 200;

/** The columns whose thread landed and whose conversation is not mounted yet. */
const arriving = new Set<symbol>();
const waiting = new Set<() => void>();

function startArrival(): () => void {
  const arrival = Symbol('column-arrival');
  arriving.add(arrival);
  return () => {
    arriving.delete(arrival);
    // Not from inside React's commit: what waits writes to the stores.
    if (arriving.size === 0) afterPaint(releaseWaiting);
  };
}

function releaseWaiting(): void {
  if (arriving.size > 0) return;
  const ready = [...waiting];
  waiting.clear();
  for (const fn of ready) fn();
}

/**
 * Runs `fn` when no column is mounting its conversation: at once, or when the
 * last one is painted. Deferred mounts that wait together are done in one commit, so
 * the next thread must not land before this one is on screen.
 */
export function afterColumnArrivals(fn: () => void): void {
  if (arriving.size === 0 && waiting.size === 0) fn();
  else waiting.add(fn);
}

/** Whether the column shows its conversation: `landed`, one deferred render later. */
export function useColumnArrival(landed: boolean): boolean {
  const deferred = useDeferredValue(landed);
  const [overdue, setOverdue] = useState(false);
  const mounting = landed && !deferred && !overdue;

  // A layout effect: the landing queue asks right after the landing's paint.
  useLayoutEffect(() => {
    if (mounting) return startArrival();
  }, [mounting]);

  useEffect(() => {
    if (!mounting) return;
    const timer = setTimeout(() => setOverdue(true), MAX_ARRIVAL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [mounting]);

  return landed && !mounting;
}
