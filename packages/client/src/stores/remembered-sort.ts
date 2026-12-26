import { create } from 'zustand';

interface SortState<T extends string> {
  sort: T;
  setSort: (sort: T) => void;
}

/** A list's order, remembered on the device under `key`. The first of `sorts` is the default. */
export function createRememberedSort<T extends string>(key: string, sorts: readonly [T, ...T[]]) {
  const readStored = (): T => {
    try {
      const stored = localStorage.getItem(key);
      return sorts.find((s) => s === stored) ?? sorts[0];
    } catch {
      return sorts[0];
    }
  };
  return create<SortState<T>>((set) => ({
    sort: readStored(),
    setSort: (sort) => {
      try {
        localStorage.setItem(key, sort);
      } catch {
        // Storage unavailable (private mode): the choice lasts for this tab only.
      }
      set({ sort });
    },
  }));
}
