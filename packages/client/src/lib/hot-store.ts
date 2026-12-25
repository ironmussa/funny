import { create, type StoreApi, type UseBoundStore } from 'zustand';

/** The module's `import.meta.hot.data`: one hot store per module. */
interface HotSlot<T> {
  hotStore?: UseBoundStore<StoreApi<T>>;
}

/**
 * Creates a store that survives Vite hot updates of its module. A hot update
 * evaluates the module again; without this, the components read a new, empty
 * store while the realtime handlers keep writing to the old one.
 *
 * The kept store takes the edited actions and any state field it did not have;
 * the values it holds stay. Pass `import.meta.hot?.data`: it is undefined in
 * production, where this is a plain `create`. Called twice, like zustand's
 * `create<T>()(...)`, so that the state's fields are inferred.
 */
export function createHotStore<T extends object>(slot: HotSlot<T> | undefined) {
  return <K extends keyof T>(
    state: Pick<T, K>,
    actions: (set: StoreApi<T>['setState'], get: StoreApi<T>['getState']) => Omit<T, K>,
  ): UseBoundStore<StoreApi<T>> => {
    const kept = slot?.hotStore;
    if (kept) {
      kept.setState((current) => ({
        ...state,
        ...current,
        ...actions(kept.setState, kept.getState),
      }));
      return kept;
    }

    // SAFETY: `state` holds the fields K of T and `actions` returns all the others.
    const store = create<T>((set, get) => ({ ...state, ...actions(set, get) }) as T);
    if (slot) slot.hotStore = store;
    return store;
  };
}
