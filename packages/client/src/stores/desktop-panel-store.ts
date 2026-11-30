import type { WSDesktopActionData, WSDesktopFrameData } from '@funny/shared';
import { create } from 'zustand';

/**
 * What each thread's agent did on the user's desktop (`funny_desktop`), for
 * the Desktop panel: its recent actions and the latest capture of the screen.
 * Fed by the `desktop-session:*` realtime events; nothing is persisted.
 */

const MAX_ACTIONS = 50;

export interface DesktopThreadView {
  actions: WSDesktopActionData[];
  frame?: WSDesktopFrameData;
}

interface DesktopPanelState {
  byThread: Record<string, DesktopThreadView>;
  applyAction: (data: WSDesktopActionData) => void;
  applyFrame: (data: WSDesktopFrameData) => void;
  clearThread: (threadId: string) => void;
}

const EMPTY: DesktopThreadView = { actions: [] };

export const useDesktopPanelStore = create<DesktopPanelState>()((set) => ({
  byThread: {},
  applyAction: (data) =>
    set((state) => {
      const view = state.byThread[data.threadId] ?? EMPTY;
      if (view.actions.some((a) => a.seq === data.seq)) return state;
      const actions = [...view.actions, data].sort((a, b) => a.seq - b.seq).slice(-MAX_ACTIONS);
      return { byThread: { ...state.byThread, [data.threadId]: { ...view, actions } } };
    }),
  applyFrame: (data) =>
    set((state) => {
      const view = state.byThread[data.threadId] ?? EMPTY;
      // A late capture never replaces a newer one.
      if (view.frame && view.frame.seq > data.seq) return state;
      return { byThread: { ...state.byThread, [data.threadId]: { ...view, frame: data } } };
    }),
  clearThread: (threadId) =>
    set((state) => {
      if (!state.byThread[threadId]) return state;
      const { [threadId]: _removed, ...rest } = state.byThread;
      return { byThread: rest };
    }),
}));

/** The desktop activity of one thread (a stable empty view when it has none). */
export function useDesktopThreadView(threadId: string | null | undefined): DesktopThreadView {
  return useDesktopPanelStore((s) => (threadId ? (s.byThread[threadId] ?? EMPTY) : EMPTY));
}
