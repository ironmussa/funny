import type { Thread } from '@funny/shared';

import type { ThreadsData } from './store';

/**
 * Every visible thread row of a session, by id, behind one subscription to
 * the collection, for the list hooks (`hooks.ts`).
 *
 * The hooks used to run one live query per list (`inArray(thread.id, ids)`).
 * The ids change each time a project's list arrives, and a new id set is a
 * new live query: compiled and filled over the whole collection again, once
 * per hook. On a reload with twenty projects that was most of two seconds of
 * main thread. Here the rows are indexed once per change, and each list picks
 * its ids from the index.
 *
 * Rows come from `readThread`, so an unchanged row keeps its reference, and
 * `selectRowsById` keeps a selection's reference while none of its rows
 * changed: a list re-renders only when one of its own threads changed.
 */
export interface ThreadRowIndex {
  /** The rows, by id. A new map after every change, the same one in between. */
  getRows(): ReadonlyMap<string, Thread>;
  subscribe(listener: () => void): () => void;
}

const indexes = new WeakMap<ThreadsData, ThreadRowIndex>();

export function threadRowIndex(data: ThreadsData): ThreadRowIndex {
  const existing = indexes.get(data);
  if (existing) return existing;

  let rows: Map<string, Thread> | null = null;
  const listeners = new Set<() => void>();
  // Lives as long as the collection; the layer's dispose() cleans both up.
  data.collection.subscribeChanges(
    () => {
      rows = null;
      for (const listener of listeners) listener();
    },
    { includeInitialState: true },
  );

  const index: ThreadRowIndex = {
    getRows() {
      if (!rows) {
        rows = new Map();
        for (const key of data.collection.keys()) {
          const row = data.readThread(String(key));
          if (row) rows.set(row.id, row);
        }
      }
      return rows;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  indexes.set(data, index);
  return index;
}

interface Selection {
  rows: ReadonlyMap<string, Thread>;
  byId: Readonly<Record<string, Thread>>;
}

/** Same ids with the same row objects. */
function sameRows(
  a: Readonly<Record<string, Thread>>,
  b: Readonly<Record<string, Thread>>,
): boolean {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((id) => a[id] === b[id]);
}

const selections = new WeakMap<readonly string[], Selection>();

/**
 * The rows of `ids` (a stable array), keyed by id. The same object while the
 * index is unchanged, and while none of these rows changed when it is not.
 */
export function selectRowsById(
  index: ThreadRowIndex,
  ids: readonly string[],
): Readonly<Record<string, Thread>> {
  const rows = index.getRows();
  const previous = selections.get(ids);
  if (previous?.rows === rows) return previous.byId;

  const byId: Record<string, Thread> = {};
  for (const id of ids) {
    const row = rows.get(id);
    if (row) byId[id] = row;
  }
  const result = previous && sameRows(previous.byId, byId) ? previous.byId : byId;
  selections.set(ids, { rows, byId: result });
  return result;
}
