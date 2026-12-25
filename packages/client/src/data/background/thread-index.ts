import type { EntityStore } from '../entities';

/**
 * The rows of a collection grouped by thread, behind one subscription to it.
 *
 * Every thread row and board card asks for its own thread's jobs and watchers.
 * A live query per row was compiled and run again for each one that mounted: a
 * third of the work of entering the kanban, nearly always for an empty answer.
 */
export interface ThreadIndex<T> {
  /** The thread's rows by id: the same object until one of them changes. */
  get(threadId: string): Readonly<Record<string, T>>;
  subscribe(listener: () => void): () => void;
}

type ThreadRow = { id: string; threadId: string };

/** The one empty answer, so a thread with no rows keeps its reference. */
const EMPTY: Readonly<Record<string, never>> = {};

const indexes = new WeakMap<object, ThreadIndex<ThreadRow>>();

/** Same ids with the same row objects. */
function sameRows<T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((id) => a[id] === b[id]);
}

function buildIndex<T extends ThreadRow>(data: EntityStore<T>): ThreadIndex<T> {
  let groups = new Map<string, Record<string, T>>();
  let stale = true;
  const listeners = new Set<() => void>();
  // Lives as long as the collection; the layer's dispose() cleans both up.
  data.collection.subscribeChanges(
    () => {
      stale = true;
      for (const listener of listeners) listener();
    },
    { includeInitialState: true },
  );

  function refresh(): void {
    const next = new Map<string, Record<string, T>>();
    for (const key of data.collection.keys()) {
      const row = data.read(key);
      if (!row) continue;
      const group = next.get(row.threadId) ?? {};
      group[row.id] = row;
      next.set(row.threadId, group);
    }
    for (const [threadId, group] of next) {
      const previous = groups.get(threadId);
      if (previous && sameRows(previous, group)) next.set(threadId, previous);
    }
    groups = next;
    stale = false;
  }

  return {
    get(threadId) {
      if (stale) refresh();
      return groups.get(threadId) ?? EMPTY;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function threadIndex<T extends ThreadRow>(data: EntityStore<T>): ThreadIndex<T> {
  // SAFETY: an index is stored only under the entity store it was built from, so its rows are T.
  const existing = indexes.get(data) as ThreadIndex<T> | undefined;
  if (existing) return existing;
  const index = buildIndex(data);
  indexes.set(data, index);
  return index;
}
