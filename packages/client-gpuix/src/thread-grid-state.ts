/**
 * The native grid of threads: which view fills the conversation dock (one
 * thread, or several threads side by side in columns) and the threads open in
 * the grid's columns, in order. Both are kept in platform storage, so the grid
 * reopens as the user left it.
 */

import {
  createStore,
  type StoreApi,
  type StorageService,
  type Unsubscribe,
} from '@funny/client-core';

export const NATIVE_GRID_STORAGE_KEY = 'thread-grid';
export const MAX_NATIVE_GRID_COLUMNS = 10;

export type NativeMainView = 'thread' | 'grid';

export interface NativeThreadGridState {
  view: NativeMainView;
  columns: readonly string[];
}

const EMPTY_GRID: NativeThreadGridState = { view: 'thread', columns: [] };

function isPlainObject(value: unknown): value is object {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The stored grid, or the empty one when the value is missing or not a grid. */
export function resolveNativeThreadGrid(value: string | null): NativeThreadGridState {
  if (!value) return EMPTY_GRID;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isPlainObject(parsed)) return EMPTY_GRID;
    const view = 'view' in parsed && parsed.view === 'grid' ? 'grid' : 'thread';
    const storedColumns = 'columns' in parsed ? parsed.columns : undefined;
    const columns = Array.isArray(storedColumns)
      ? [
          ...new Set(
            storedColumns.filter((id): id is string => typeof id === 'string' && id.length > 0),
          ),
        ].slice(0, MAX_NATIVE_GRID_COLUMNS)
      : [];
    return { view, columns };
  } catch {
    return EMPTY_GRID;
  }
}

/**
 * The columns with `threadId` open. A thread already in the grid keeps its
 * column; a new one goes at the end, and a full grid drops its first column.
 */
export function withGridColumn(columns: readonly string[], threadId: string): readonly string[] {
  if (columns.includes(threadId)) return columns;
  const next = [...columns, threadId];
  return next.length > MAX_NATIVE_GRID_COLUMNS ? next.slice(-MAX_NATIVE_GRID_COLUMNS) : next;
}

export function withoutGridColumn(columns: readonly string[], threadId: string): readonly string[] {
  return columns.includes(threadId) ? columns.filter((id) => id !== threadId) : columns;
}

export class NativeThreadGridService {
  readonly state: StoreApi<NativeThreadGridState>;
  private readonly unsubscribe: Unsubscribe;

  constructor(private readonly storage: StorageService) {
    this.state = createStore<NativeThreadGridState>(() =>
      resolveNativeThreadGrid(storage.read(NATIVE_GRID_STORAGE_KEY)),
    );
    this.unsubscribe = storage.subscribe((change) => {
      if (change.key !== NATIVE_GRID_STORAGE_KEY) return;
      this.state.setState(resolveNativeThreadGrid(change.value));
    });
  }

  current(): NativeThreadGridState {
    return this.state.getState();
  }

  setView(view: NativeMainView): void {
    this.save({ ...this.current(), view });
  }

  /** Opens `threadId` in a column (it keeps its column when already open). */
  addColumn(threadId: string): void {
    const current = this.current();
    this.save({ ...current, columns: withGridColumn(current.columns, threadId) });
  }

  removeColumn(threadId: string): void {
    const current = this.current();
    this.save({ ...current, columns: withoutGridColumn(current.columns, threadId) });
  }

  /** Forgets the columns (on logout: the next user must not see them). */
  clear(): void {
    this.save({ ...this.current(), columns: [] });
  }

  dispose(): void {
    this.unsubscribe();
  }

  private save(next: NativeThreadGridState): void {
    const current = this.current();
    if (current.view === next.view && current.columns === next.columns) return;
    this.state.setState(next);
    this.storage.write(NATIVE_GRID_STORAGE_KEY, JSON.stringify(next));
  }
}
