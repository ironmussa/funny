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
 * A thread that lands while nothing else is landing does so at once.
 */
import { gridCellInView } from '@/components/live-columns/grid-cell-in-view';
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
  now: () => number;
  /** A landing waited this long for its turn. */
  waited: (ms: number) => void;
}

export function createLandingQueue(deps: LandingQueueDeps) {
  const waiting: Waiting[] = [];
  /** A landed thread has not been painted yet. */
  let painting = false;

  /** Runs `land`; true when it wrote a thread, so the next one waits for a frame. */
  const landNow = (land: () => boolean): boolean => {
    const landed = land();
    if (landed) {
      painting = true;
      deps.afterPaint(() => {
        painting = false;
        next();
      });
    }
    return landed;
  };

  const takeFirst = (): Waiting | undefined => {
    if (waiting.length < 2) return waiting.shift();
    const ranks = waiting.map((entry) => deps.rank(entry.threadId));
    // The first of the lowest rank: threads of one rank keep their order.
    return waiting.splice(ranks.indexOf(Math.min(...ranks)), 1)[0];
  };

  function next(): void {
    // A landing nobody wants any more writes nothing: the next one takes its turn.
    while (!painting) {
      const entry = takeFirst();
      if (!entry) return;
      deps.waited(deps.now() - entry.queuedAt);
      entry.run();
    }
  }

  return {
    /** Lands a thread now, or when its turn comes. Resolves with what `land` returned. */
    land(threadId: string, land: () => boolean): Promise<boolean> {
      return new Promise((resolve, reject) => {
        const run = () => {
          try {
            resolve(landNow(land));
          } catch (error) {
            reject(error);
          }
        };
        if (painting) waiting.push({ threadId, queuedAt: deps.now(), run });
        else run();
      });
    },

    /** Whether the thread's snapshot is here but waits for its turn. */
    isWaiting: (threadId: string): boolean => waiting.some((entry) => entry.threadId === threadId),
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
  now: () => performance.now(),
  waited: (ms) =>
    metric('thread.load.queue_ms', Math.round(ms), {
      unit: 'ms',
      type: 'gauge',
      attributes: { path: 'live' },
    }),
});
