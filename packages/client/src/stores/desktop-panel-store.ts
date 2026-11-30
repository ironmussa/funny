import type {
  DesktopStreamSource,
  DesktopStreamState,
  WSDesktopActionData,
  WSDesktopFrameData,
} from '@funny/shared';
import { create } from 'zustand';

/**
 * What each thread's agent did on the user's desktop (`funny_desktop`), for
 * the Desktop panel: its recent actions and the latest capture of the screen.
 * Fed by the `desktop-session:*` realtime events; nothing is persisted.
 *
 * `usedBy` is the threads whose agent used the desktop since the runner
 * started: the sidebar marks them, like the threads with a live browser.
 * Seeded from the runner on every connect (`loadDesktopThreads`, in
 * desktop-threads-loader.ts), then kept current by the action events; a
 * deleted thread loses its mark.
 *
 * Also the live stream of the user's screen (one per user, not per thread):
 * its state and, for a video stream, the decoded size (the decoder draws on
 * the panel's canvas, desktop-stream-video.ts), or for a JPEG stream its
 * latest frame, as an object URL this store owns (it revokes the previous
 * one when a newer frame arrives).
 */

const MAX_ACTIONS = 50;

export interface DesktopThreadView {
  actions: WSDesktopActionData[];
  frame?: WSDesktopFrameData;
}

interface DesktopStreamFrame {
  /** An object URL of the JPEG. */
  src: string;
  seq: number;
  width: number;
  height: number;
  at: number;
}

export interface DesktopStreamVideoSize {
  width: number;
  height: number;
}

interface DesktopPanelState {
  /** The Desktop dock is shown. Not kept across reloads, like the browser's. */
  open: boolean;
  setOpen: (open: boolean) => void;
  byThread: Record<string, DesktopThreadView>;
  /** Threads whose agent used the desktop, keyed by thread id. */
  usedBy: Record<string, true>;
  /** Replace every mark with the runner's list (on connect). */
  replaceUsedBy: (threadIds: readonly string[]) => void;
  stream: {
    state: DesktopStreamState;
    reason?: string;
    /** The latest JPEG frame, when the stream is not video. */
    frame: DesktopStreamFrame | null;
    /** The size of the decoded video, when the stream is video (the panel draws it on a canvas). */
    video: DesktopStreamVideoSize | null;
  };
  /** What the live view shows: the whole screen or one window. Kept while the page lives. */
  streamSource: DesktopStreamSource;
  setStreamSource: (source: DesktopStreamSource) => void;
  applyStreamState: (state: DesktopStreamState, reason?: string) => void;
  applyStreamVideo: (size: DesktopStreamVideoSize) => void;
  applyStreamFrame: (frame: DesktopStreamFrame) => void;
  applyAction: (data: WSDesktopActionData) => void;
  applyFrame: (data: WSDesktopFrameData) => void;
  clearThread: (threadId: string) => void;
}

const EMPTY: DesktopThreadView = { actions: [] };

function revoke(frame: DesktopStreamFrame | null | undefined): void {
  if (frame && typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(frame.src);
}

export const useDesktopPanelStore = create<DesktopPanelState>()((set) => ({
  open: false,
  setOpen: (open) => set((state) => (state.open === open ? state : { open })),
  byThread: {},
  usedBy: {},
  replaceUsedBy: (threadIds) =>
    set({ usedBy: Object.fromEntries(threadIds.map((id) => [id, true as const])) }),
  stream: { state: 'stopped', frame: null, video: null },
  streamSource: 'screen',
  setStreamSource: (streamSource) =>
    set((state) => (state.streamSource === streamSource ? state : { streamSource })),
  applyStreamState: (state, reason) =>
    set((current) => {
      // A stopped stream shows no stale screen.
      if (state === 'stopped' || state === 'unavailable') revoke(current.stream.frame);
      const off = state === 'stopped' || state === 'unavailable';
      const frame = off ? null : current.stream.frame;
      const video = off ? null : current.stream.video;
      return { stream: { state, reason, frame, video } };
    }),
  applyStreamVideo: (size) =>
    set((current) => {
      const { video, frame, state } = current.stream;
      if (state === 'live' && video?.width === size.width && video.height === size.height) {
        return current;
      }
      revoke(frame);
      return { stream: { state: 'live', frame: null, video: size } };
    }),
  applyStreamFrame: (frame) =>
    set((current) => {
      const previous = current.stream.frame;
      if (previous && previous.seq >= frame.seq && frame.seq > 1) {
        revoke(frame);
        return current;
      }
      revoke(previous);
      return { stream: { state: 'live', frame, video: null } };
    }),
  applyAction: (data) =>
    set((state) => {
      const view = state.byThread[data.threadId] ?? EMPTY;
      if (view.actions.some((a) => a.seq === data.seq)) return state;
      const actions = [...view.actions, data].sort((a, b) => a.seq - b.seq).slice(-MAX_ACTIONS);
      const byThread = { ...state.byThread, [data.threadId]: { ...view, actions } };
      const usedBy = state.usedBy[data.threadId]
        ? state.usedBy
        : { ...state.usedBy, [data.threadId]: true as const };
      return { byThread, usedBy };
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
      if (!state.byThread[threadId] && !state.usedBy[threadId]) return state;
      const { [threadId]: _removed, ...byThread } = state.byThread;
      const { [threadId]: _unmarked, ...usedBy } = state.usedBy;
      return { byThread, usedBy };
    }),
}));

/** Whether this thread's agent used the user's desktop (the sidebar's desktop mark). */
export function useThreadUsesDesktop(threadId: string): boolean {
  return useDesktopPanelStore((s) => !!s.usedBy[threadId]);
}

/** The desktop activity of one thread (a stable empty view when it has none). */
export function useDesktopThreadView(threadId: string | null | undefined): DesktopThreadView {
  return useDesktopPanelStore((s) => (threadId ? (s.byThread[threadId] ?? EMPTY) : EMPTY));
}

/** The live stream of the user's screen. */
export function useDesktopStreamView(): DesktopPanelState['stream'] {
  return useDesktopPanelStore((s) => s.stream);
}
