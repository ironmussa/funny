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
 * Also the live stream of the desktop the panel shows (`shownDesktop`): the
 * user's own screen (one per user, not per thread), or the screen of a sandbox
 * thread (openspec sandbox-desktop-variants). Showing another desktop drops
 * the picture and notes of the one before, and an event of a desktop that is
 * not shown is not applied (`isDesktopShown`). The stream is
 * its state and, for a video stream, the decoded size (the decoder draws on
 * the panel's canvas, stream-video.ts), or for a JPEG stream its
 * latest frame, as an object URL this store owns (it revokes the previous
 * one when a newer frame arrives).
 */

const MAX_ACTIONS = 50;

/**
 * Something the panel did that the activity list shows beside the agent's
 * actions: the live view started or stopped, or a capture of the screen was
 * taken after an action (or could not be).
 */
export interface DesktopPanelNote {
  id: string;
  kind: 'live-started' | 'live-stopped' | 'captured' | 'capture-unavailable';
  at: number;
  /** The live view's source when it started, why it stopped, or why a capture is unavailable. */
  detail?: string;
}

/** The user's own computer, as the desktop the panel shows; a sandbox's is its thread id. */
const OWN_DESKTOP = '';

export interface DesktopThreadView {
  actions: WSDesktopActionData[];
  frame?: WSDesktopFrameData;
  /** The captures taken after this thread's actions. */
  notes?: DesktopPanelNote[];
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
  byThread: Record<string, DesktopThreadView>;
  /** Threads whose agent used the desktop, keyed by thread id. */
  usedBy: Record<string, true>;
  /** Replace every mark with the runner's list (on connect). */
  replaceUsedBy: (threadIds: readonly string[]) => void;
  /** Whose screen `stream` is: a sandbox thread's id, or empty for the user's own. */
  shownDesktop: string;
  /** Show the desktop of this sandbox thread, or with null the user's own. */
  showDesktop: (sandboxThreadId: string | null) => void;
  stream: {
    state: DesktopStreamState;
    reason?: string;
    /** The latest JPEG frame, when the stream is not video. */
    frame: DesktopStreamFrame | null;
    /** The size of the decoded video, when the stream is video (the panel draws it on a canvas). */
    video: DesktopStreamVideoSize | null;
  };
  /** The live view starting and stopping (one stream per user, so shown in every thread's list). */
  streamNotes: DesktopPanelNote[];
  /** What the live view of the user's own desktop shows: the whole screen or one window. Kept while the page lives. */
  streamSource: DesktopStreamSource;
  /**
   * The app whose window the live view follows: the app of the agent's latest
   * successful desktop action. A source the user chooses stops following it.
   */
  streamApp: string | null;
  /** The user's choice of what the live view shows (it stops following the agent's app). */
  setStreamSource: (source: DesktopStreamSource) => void;
  applyStreamState: (state: DesktopStreamState, reason?: string) => void;
  applyStreamVideo: (size: DesktopStreamVideoSize) => void;
  applyStreamFrame: (frame: DesktopStreamFrame) => void;
  applyAction: (data: WSDesktopActionData) => void;
  applyFrame: (data: WSDesktopFrameData) => void;
  clearThread: (threadId: string) => void;
}

const EMPTY: DesktopThreadView = { actions: [] };
const NO_NOTES: DesktopPanelNote[] = [];

function withNote(notes: DesktopPanelNote[] | undefined, note: DesktopPanelNote) {
  return [...(notes ?? []), note].slice(-MAX_ACTIONS);
}

/** The note a stream state change leaves in the list, or null when it is not a start or a stop. */
function streamNote(
  from: DesktopStreamState,
  to: DesktopStreamState,
  source: DesktopStreamSource,
  reason: string | undefined,
): DesktopPanelNote | null {
  const at = Date.now();
  if (to === 'live' && from !== 'live') {
    return { id: `live-started-${at}`, kind: 'live-started', at, detail: source };
  }
  const running = from === 'starting' || from === 'consent' || from === 'live';
  if ((to === 'stopped' || to === 'unavailable') && running) {
    return { id: `live-stopped-${at}`, kind: 'live-stopped', at, detail: reason };
  }
  return null;
}

/** What the live view shows: a sandbox's is always its whole screen. */
const shownSource = (state: Pick<DesktopPanelState, 'shownDesktop' | 'streamSource'>) =>
  state.shownDesktop === OWN_DESKTOP ? state.streamSource : 'screen';

function revoke(frame: DesktopStreamFrame | null | undefined): void {
  if (frame && typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(frame.src);
}

export const useDesktopPanelStore = create<DesktopPanelState>()((set) => ({
  byThread: {},
  usedBy: {},
  replaceUsedBy: (threadIds) =>
    set({ usedBy: Object.fromEntries(threadIds.map((id) => [id, true as const])) }),
  shownDesktop: OWN_DESKTOP,
  showDesktop: (sandboxThreadId) =>
    set((current) => {
      const shownDesktop = sandboxThreadId ?? OWN_DESKTOP;
      if (current.shownDesktop === shownDesktop) return current;
      revoke(current.stream.frame);
      const stream = { state: 'stopped' as const, frame: null, video: null };
      return { shownDesktop, stream, streamNotes: [] };
    }),
  stream: { state: 'stopped', frame: null, video: null },
  streamNotes: [],
  streamSource: 'screen',
  streamApp: null,
  setStreamSource: (streamSource) =>
    set((state) =>
      state.streamSource === streamSource && state.streamApp === null
        ? state
        : { streamSource, streamApp: null },
    ),
  applyStreamState: (state, reason) =>
    set((current) => {
      // A stopped stream shows no stale screen.
      if (state === 'stopped' || state === 'unavailable') revoke(current.stream.frame);
      const off = state === 'stopped' || state === 'unavailable';
      const frame = off ? null : current.stream.frame;
      const video = off ? null : current.stream.video;
      const note = streamNote(current.stream.state, state, shownSource(current), reason);
      const stream = { state, reason, frame, video };
      return note ? { stream, streamNotes: withNote(current.streamNotes, note) } : { stream };
    }),
  applyStreamVideo: (size) =>
    set((current) => {
      const { video, frame, state } = current.stream;
      if (state === 'live' && video?.width === size.width && video.height === size.height) {
        return current;
      }
      revoke(frame);
      const stream = { state: 'live' as const, frame: null, video: size };
      const note = streamNote(state, 'live', shownSource(current), undefined);
      return note ? { stream, streamNotes: withNote(current.streamNotes, note) } : { stream };
    }),
  applyStreamFrame: (frame) =>
    set((current) => {
      const previous = current.stream.frame;
      if (previous && previous.seq >= frame.seq && frame.seq > 1) {
        revoke(frame);
        return current;
      }
      revoke(previous);
      const stream = { state: 'live' as const, frame, video: null };
      const note = streamNote(current.stream.state, 'live', shownSource(current), undefined);
      return note ? { stream, streamNotes: withNote(current.streamNotes, note) } : { stream };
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
      // The live view follows the window of the app the agent works on, never
      // the whole screen when the agent acts on one app. A sandbox's app is not
      // on the user's desktop.
      const follow =
        data.ok && data.app && !data.sandbox
          ? { streamSource: 'window' as const, streamApp: data.app }
          : {};
      return { byThread, usedBy, ...follow };
    }),
  applyFrame: (data) =>
    set((state) => {
      const view = state.byThread[data.threadId] ?? EMPTY;
      // A late capture never replaces a newer one.
      if (view.frame && view.frame.seq > data.seq) return state;
      const id = `capture-${data.seq}`;
      const notes = view.notes?.some((n) => n.id === id)
        ? view.notes
        : withNote(view.notes, {
            id,
            kind: data.path ? 'captured' : 'capture-unavailable',
            at: data.at,
            detail: data.unavailable,
          });
      return {
        byThread: { ...state.byThread, [data.threadId]: { ...view, frame: data, notes } },
      };
    }),
  clearThread: (threadId) =>
    set((state) => {
      if (!state.byThread[threadId] && !state.usedBy[threadId]) return state;
      const { [threadId]: _removed, ...byThread } = state.byThread;
      const { [threadId]: _unmarked, ...usedBy } = state.usedBy;
      return { byThread, usedBy };
    }),
}));

/** Whether the panel shows the desktop an event names: a sandbox thread's, or with none the user's own. */
export function isDesktopShown(sandboxThreadId: string | null | undefined): boolean {
  return useDesktopPanelStore.getState().shownDesktop === (sandboxThreadId ?? OWN_DESKTOP);
}

/** Whether this thread's agent used the user's desktop (the sidebar's desktop mark). */
export function useThreadUsesDesktop(threadId: string): boolean {
  return useDesktopPanelStore((s) => !!s.usedBy[threadId]);
}

/** The desktop activity of one thread (a stable empty view when it has none). */
export function useDesktopThreadView(threadId: string | null | undefined): DesktopThreadView {
  return useDesktopPanelStore((s) => (threadId ? (s.byThread[threadId] ?? EMPTY) : EMPTY));
}

/** The live view's start and stop notes (the same in every thread's list). */
export function useDesktopStreamNotes(): DesktopPanelNote[] {
  return useDesktopPanelStore((s) => s.streamNotes ?? NO_NOTES);
}

/** The live stream of the desktop the panel shows. */
export function useDesktopStreamView(): DesktopPanelState['stream'] {
  return useDesktopPanelStore((s) => s.stream);
}
