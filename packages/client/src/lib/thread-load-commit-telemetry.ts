import { metric } from '@/lib/telemetry';

/**
 * How long a fetched thread takes to reach the screen after the store holds it.
 *
 * `http.client.handling_ms` for `threads.get` averages 1.5 s while the parse
 * (~1 ms) and the store steps (`thread.load.apply_ms`, under 80 ms) are short:
 * the rest is after the store write. Each publish of a fetched thread is
 * marked here; the conversation that renders it reports, in its layout effect,
 * `thread.load.commit_ms` (publish → React commit of the conversation, its
 * children's layout effects included) and, a frame later,
 * `thread.load.paint_ms` (publish → the frame after that commit). The gap
 * between them is layout and paint; a long `commit_ms` with a short render is
 * React waiting (a transition yielding to other work). Unlike `ui.react_commit`
 * this works in a production build.
 *
 * A hidden page produces no frame until it is shown again, so its samples would
 * measure how long the user was away (15 of them added up to 3,927 s in one
 * telemetry window). A load during which the page was hidden is not reported.
 */

/** Which path landed the thread: a selection, or a grid column's live load. */
type ThreadLoadPath = 'select' | 'live';
/** Whether the store write ran inside `startTransition`. */
type PublishPriority = 'urgent' | 'transition';

interface Pending {
  at: number;
  path: ThreadLoadPath;
  priority: PublishPriority;
  messages: number;
  /** `hiddenCount` when it was published. */
  hidden: number;
}

/** A publish that no conversation committed within this is dropped (the view closed). */
const PENDING_TTL_MS = 10_000;
/** Bounds the marks when many threads load at once (a grid) and few are shown. */
const MAX_PENDING = 50;

interface TrackerDeps {
  now: () => number;
  emit: (name: string, valueMs: number, attributes: Record<string, string>) => void;
  /** Runs `fn` once the frame after the current commit was produced. */
  afterNextFrame: (fn: () => void) => void;
  /** Whether the page is hidden now. */
  isHidden: () => boolean;
  /** How many times the page was hidden so far. */
  hiddenCount: () => number;
}

export function createThreadLoadCommitTracker(deps: TrackerDeps) {
  const pending = new Map<string, Pending>();
  const visibleSince = (mark: Pending) => !deps.isHidden() && deps.hiddenCount() === mark.hidden;

  return {
    /** The fetched thread `threadId` is about to be written to the store. */
    published(
      threadId: string,
      path: ThreadLoadPath,
      priority: PublishPriority,
      messages: number,
    ): void {
      if (pending.size >= MAX_PENDING && !pending.has(threadId)) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
      pending.delete(threadId);
      if (deps.isHidden()) return;
      pending.set(threadId, {
        at: deps.now(),
        path,
        priority,
        messages,
        hidden: deps.hiddenCount(),
      });
    },

    /** A conversation committed with the payload of `threadId`. */
    committed(threadId: string): void {
      const mark = pending.get(threadId);
      if (!mark) return;
      pending.delete(threadId);
      const committedAt = deps.now();
      if (committedAt - mark.at > PENDING_TTL_MS || !visibleSince(mark)) return;
      const attributes = {
        path: mark.path,
        priority: mark.priority,
        messages: String(mark.messages),
      };
      deps.emit('thread.load.commit_ms', committedAt - mark.at, attributes);
      deps.afterNextFrame(() => {
        if (!visibleSince(mark)) return;
        deps.emit('thread.load.paint_ms', deps.now() - mark.at, attributes);
      });
    },
  };
}

/** After the next animation frame and the task that follows it: the frame was painted. */
function afterNextFrame(fn: () => void): void {
  requestAnimationFrame(() => setTimeout(fn, 0));
}

let timesHidden = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') timesHidden += 1;
  });
}

export const threadLoadCommits = createThreadLoadCommitTracker({
  now: () => performance.now(),
  emit: (name, valueMs, attributes) =>
    metric(name, Math.round(valueMs), { unit: 'ms', type: 'gauge', attributes }),
  afterNextFrame,
  isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  hiddenCount: () => timesHidden,
});
