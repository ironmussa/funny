import { create } from 'zustand';

interface ThreadKeyedState<In, Stored = In> {
  byThread: Record<string, Stored>;
  record: (threadId: string, value: In) => void;
  clear: (threadId: string) => void;
}

/**
 * A store of one ephemeral value per thread (what its agent is doing now),
 * recorded from a realtime event and cleared when that stops being true.
 * `toStored` turns the event's value into the kept one.
 */
export function createThreadKeyedStore<In, Stored = In>(toStored: (value: In) => Stored) {
  return create<ThreadKeyedState<In, Stored>>((set) => ({
    byThread: {},
    record: (threadId, value) =>
      set((state) => ({ byThread: { ...state.byThread, [threadId]: toStored(value) } })),
    clear: (threadId) =>
      set((state) => {
        if (!(threadId in state.byThread)) return state;
        const { [threadId]: _cleared, ...rest } = state.byThread;
        return { byThread: rest };
      }),
  }));
}
