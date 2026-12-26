/**
 * Signals that something a loaded commit graph shows is out of date for a
 * reason the git status fingerprint cannot see:
 *
 * - its history, e.g. the runtime found a branch's PR after it served the
 *   graph without its badge;
 * - the uncommitted lines of its branches, scanned again after the runtime
 *   served the last known ones.
 *
 * Keyed like the review pane: thread-mode graphs by thread id, project-mode
 * graphs by project id. A history change keyed by project id is about the whole
 * repository, so it concerns the graphs of the project's threads too
 * (`useGitHistoryChanged` matches them).
 */

/** The key of a change that may concern any graph: events were missed. */
export const EVERY_GIT_HISTORY = '*';

/** `Detail` says more about the change, for the listeners that can use it. */
function createSignal<Detail extends unknown[] = []>() {
  type Listener = (key: string, ...detail: Detail) => void;
  const listeners = new Set<Listener>();
  return {
    notify(key: string, ...detail: Detail): void {
      for (const listener of listeners) listener(key, ...detail);
    },
    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const history = createSignal();
/** With the branches that changed; without them, any may have. */
const uncommittedStats = createSignal<[branches?: readonly string[]]>();

export const notifyGitHistoryChanged = history.notify;
export const subscribeGitHistoryChanged = history.subscribe;
export const notifyUncommittedStatsChanged = uncommittedStats.notify;
export const subscribeUncommittedStatsChanged = uncommittedStats.subscribe;
