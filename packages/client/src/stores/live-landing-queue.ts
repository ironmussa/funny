/**
 * Lands the grid's fetched threads one at a time, with a painted frame between
 * two of them, the one the user is looking at first.
 *
 * Opening a grid fetches every column at once, and the answers arrive within a
 * few milliseconds. Each landing renders a whole conversation (40-95 ms), and
 * landed back to back they shared one frame: nine columns committed in under
 * 100 ms each and none was painted before 440-830 ms. The store write cannot be
 * a React transition: Zustand's subscriptions (`useSyncExternalStore`) always
 * render synchronously, so the frame has to be left between two writes.
 *
 * The first one waits for a frame too. The thread list prefetches a row on
 * hover, so on a click the thread is often here already: landed at once, its
 * conversation (100-400 ms) rendered before the click itself was painted.
 *
 * Nothing lands while the grid glides to a column: a conversation rendered in
 * the middle of it stopped the grid, which then jumped to where it should be.
 * Nor while a column mounts its conversation (`column-arrival.ts`): both would
 * be mounted in one block.
 *
 * Work nobody sees yet waits for the queue to be empty (`whenIdle`): done
 * between two landings, it put off every column still waiting for its turn.
 */
import { afterColumnArrivals } from '@/components/live-columns/column-arrival';
import { gridCellInView } from '@/components/live-columns/grid-cell-in-view';
import { afterGridGlide } from '@/components/live-columns/grid-glide';
import { afterPaint } from '@/lib/after-paint';
import { isGridRoute } from '@/lib/grid-route';
import { metric } from '@/lib/telemetry';

import { getSelectingThreadId, getUrlThreadId } from './thread-store-internals';
import { useUIStore } from './ui-store';

/** Lower lands first. */
type LandingRank = number;

interface Waiting {
  threadId: string;
  queuedAt: number;
  run: () => void;
}

interface LandingQueueDeps {
  /** Asked when a landing's turn comes, so a column selected meanwhile goes first. */
  rank: (threadId: string) => LandingRank;
  afterPaint: (fn: () => void) => void;
  /** Runs `fn` when no landing would stop what is moving, nor join a mount under way. */
  whenStill: (fn: () => void) => void;
  now: () => number;
  /** A landing waited this long for its turn. */
  waited: (ms: number) => void;
}

export function createLandingQueue(deps: LandingQueueDeps) {
  const waiting: Waiting[] = [];
  /** A frame was asked for: the next landing's turn comes once it is painted and the grid is still. */
  let awaitingPaint = false;
  const idleCallbacks = new Set<() => void>();

  const isIdle = (): boolean => waiting.length === 0 && !awaitingPaint;

  const runIdleCallbacks = (): void => {
    const ready = [...idleCallbacks];
    idleCallbacks.clear();
    for (const fn of ready) fn();
  };

  const nextAfterPaint = (): void => {
    if (awaitingPaint) return;
    awaitingPaint = true;
    deps.afterPaint(() =>
      deps.whenStill(() => {
        awaitingPaint = false;
        next();
      }),
    );
  };

  const takeFirst = (): Waiting | undefined => {
    if (waiting.length < 2) return waiting.shift();
    const ranks = waiting.map((entry) => deps.rank(entry.threadId));
    // The first of the lowest rank: threads of one rank keep their order.
    return waiting.splice(ranks.indexOf(Math.min(...ranks)), 1)[0];
  };

  function next(): void {
    // A landing nobody wants any more writes nothing: the next one takes its turn.
    while (!awaitingPaint) {
      const entry = takeFirst();
      if (!entry) {
        runIdleCallbacks();
        return;
      }
      deps.waited(deps.now() - entry.queuedAt);
      entry.run();
    }
  }

  return {
    /** Lands a thread when its turn comes. Resolves with what `land` returned: whether it wrote. */
    land(threadId: string, land: () => boolean): Promise<boolean> {
      return new Promise((resolve, reject) => {
        const run = () => {
          try {
            const landed = land();
            if (landed) nextAfterPaint();
            resolve(landed);
          } catch (error) {
            reject(error);
          }
        };
        waiting.push({ threadId, queuedAt: deps.now(), run });
        nextAfterPaint();
      });
    },

    /** Whether the thread's snapshot is here but waits for its turn. */
    isWaiting: (threadId: string): boolean => waiting.some((entry) => entry.threadId === threadId),

    /**
     * Runs `fn` when no thread waits to land and the last one is painted: at
     * once when that is so already. Returns how to cancel it.
     */
    whenIdle(fn: () => void): () => void {
      if (isIdle()) {
        fn();
        return () => {};
      }
      // Its own entry, so one function given twice runs and cancels twice.
      const callback = () => fn();
      idleCallbacks.add(callback);
      return () => idleCallbacks.delete(callback);
    },
  };
}

/** The thread in use first, then the columns in view, then those scrolled out of it. */
function landingRank(threadId: string): LandingRank {
  if (threadId === getSelectingThreadId() || threadId === getUrlThreadId()) return 0;
  if (isGridRoute() && useUIStore.getState().gridSelectedThreadId === threadId) return 0;
  return gridCellInView(threadId) ? 1 : 2;
}

export const liveLandings = createLandingQueue({
  rank: landingRank,
  afterPaint,
  whenStill: (fn) => afterGridGlide(() => afterColumnArrivals(fn)),
  now: () => performance.now(),
  waited: (ms) =>
    metric('thread.load.queue_ms', Math.round(ms), {
      unit: 'ms',
      type: 'gauge',
      attributes: { path: 'live' },
    }),
});
