/**
 * Browser annotator panel state.
 *
 * Annotation / URL / tool state is ephemeral by design: cleared on panel close
 * and after a successful send. No DB or localStorage persistence for those.
 *
 * Persisted to localStorage (survive panel close + reload):
 *   - `browserPanelWidth` — user's preferred panel width
 *   - `defaultModel` — model the Send dialog opens with (set when the user
 *     last sent something; project is now derived from the project header
 *     where the panel was opened, so no defaultProjectId here)
 *   - `sentHistory` — last N sent threads (id / title / project / sentAt)
 *
 * The frame quality (auto / high / saver) is in `stream-quality-store`, with
 * the Desktop and Device panels' own.
 *
 * Runtime log level override (DevTools console):
 *   __funnyLog.setNamespaceLevel('browser-panel', 'debug')
 *
 * Or via URL/localStorage key: `funny:log-ns:browser-panel` = 'debug' | 'info' | 'warn' | 'error'.
 */

import {
  threadBrowserSessionId,
  type BrowserSessionController,
  type BrowserSessionHostKind,
  type WSBrowserSessionDialogData,
} from '@funny/shared';
import type { AnnotationDomInfo } from '@funny/shared/dom/extract';
import type { StoreApi } from 'zustand';

import {
  BROWSER_SESSION_VIEWPORT_HEIGHT,
  BROWSER_SESSION_VIEWPORT_WIDTH,
} from '@/lib/browser-session-viewport';
import { createClientLogger } from '@/lib/client-logger';
import { createHotStore } from '@/lib/hot-store';
import { metric } from '@/lib/telemetry';
/**
 * Captured DOM-element metadata returned by the runner's CDP inspect helpers,
 * or by the same-origin iframe path. Single source of truth lives in
 * `@funny/shared/dom/extract` so the runtime and client share the same shape.
 * Optional on annotations because (a) legacy iframe annotations don't have
 * this, (b) `elementFromPoint` can return null over blank regions.
 */
export type { AnnotationDomInfo };

export const DRAW_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ffffff'] as const;

export interface AnnotationRegionDom {
  rect: { x: number; y: number; w: number; h: number };
  elements: AnnotationDomInfo[];
}

/** A point as fractions of the overlay (0 to 1). */
export interface DrawPoint {
  x: number;
  y: number;
}

export interface DrawStroke {
  color: string;
  points: DrawPoint[];
}

/** The page a drawing was made on, and the part of the overlay it filled (fractions). */
export interface DrawPage {
  src: string;
  box: { x: number; y: number; w: number; h: number };
}

export type Annotation =
  | { id: string; kind: 'pin'; x: number; y: number; note: string; dom?: AnnotationDomInfo }
  | {
      id: string;
      kind: 'region';
      x: number;
      y: number;
      w: number;
      h: number;
      note: string;
      dom?: AnnotationRegionDom;
    }
  | {
      id: string;
      kind: 'draw';
      strokes: DrawStroke[];
      /** Width / height of the overlay it was drawn on. */
      aspect: number;
      page?: DrawPage;
      /** The picture sent to the agent; empty until Send renders it. */
      dataUrl: string;
      /** The first stroke's color. */
      color: string;
      note: string;
    };

/**
 * Distributive Omit — `Omit<Annotation, 'id'>` collapses the union to its
 * common keys; this preserves discrimination per variant.
 */
type AnnotationInput = Annotation extends infer T
  ? T extends { id: string }
    ? Omit<T, 'id'>
    : never
  : never;

export type Tool = 'browse' | 'pin' | 'region' | 'draw';

type BrowserSessionDialog = NonNullable<WSBrowserSessionDialogData['dialog']>;

type SessionStatus =
  | 'idle' // No session
  | 'spawning' // Open request sent, waiting for `ready`
  | 'attaching' // Attach-only probe for a thread's session: `ready` if it exists, `not_found` if not
  | 'ready' // Receiving frames
  | 'disconnected' // Session ended (closed, error, runner restart)
  | 'too-many-sessions'; // Runner rejected — over the cap

interface SentHistoryEntry {
  threadId: string;
  title: string;
  projectId: string;
  annotationCount: number;
  sentAt: number;
}

interface BrowserPanelState {
  /**
   * Whether the panel is open. One flag for every thread: switching threads
   * (or grid columns) changes what the panel shows, never whether it is there.
   */
  open: boolean;
  /** Thread the panel's session follows; `undefined` until the first sync. */
  panelThreadId: string | null | undefined;
  url: string;
  loadedUrl: string | null;
  /**
   * User-facing message when the iframe fails to load (X-Frame-Options / CSP
   * blocking, or onload timeout). Cleared when a new URL is submitted or a
   * successful load fires.
   */
  loadError: string | null;
  tool: Tool;
  drawColor: string;
  annotations: Annotation[];
  /**
   * Whether annotation overlays (pin markers, region rectangles, draw canvas)
   * are visible. Data is preserved when off — only the visual layer hides.
   * Mirrors the extension's "Toggle annotation visibility" affordance.
   */
  overlaysVisible: boolean;

  /** Panel width in CSS pixels. Persisted to localStorage. */
  browserPanelWidth: number;
  /** Last-used model in the Send dialog. Persisted to localStorage. */
  defaultModel: string;
  /** Persisted ring buffer of recent sends. */
  sentHistory: SentHistoryEntry[];

  /**
   * Runner-managed browser session (CDP-streamed Chromium). Replaces the V1
   * iframe model. Null when the panel is closed or no URL has been loaded.
   */
  sessionId: string | null;
  /**
   * Thread the session is bound to (`thread:<id>` session ids). Thread-bound
   * sessions are shared with the agent: closing the panel only detaches.
   */
  sessionThreadId: string | null;
  /** Page viewport of the session — input and overlays scale to it. */
  viewport: { width: number; height: number };
  /**
   * The device size an embedded (native) tab shows, centered in the panel and
   * scaled down to fit; null fills the panel. A streamed session resizes its
   * page instead (`resizeViewport`).
   */
  nativeDevice: { width: number; height: number } | null;
  /** Who drives a thread-bound session: the agent, or the user once they drove the page. */
  controller: BrowserSessionController;
  /** Why the agent asked the user to take the page (a login, a CAPTCHA), until they answer. */
  takeoverRequest: string | null;
  /** Whether the session's page audio is muted (sessions start muted). */
  audioMuted: boolean;
  /** JavaScript dialog waiting for an answer (the page is frozen meanwhile). */
  dialog: BrowserSessionDialog | null;
  sessionStatus: SessionStatus;
  /**
   * Set to a human-readable error message when the runner rejects open or
   * reports a fatal session error. Cleared on next successful open.
   */
  sessionError: string | null;
  /** Host kind reported by the runner for the active session (`embedded` or `headless`). */
  sessionHost: BrowserSessionHostKind | null;
  /** Hosting desktop instance id when `sessionHost === 'embedded'`. */
  sessionDesktopInstanceId: string | null;
  /** CDP target id of the active tab for native placement. */
  sessionTargetId: string | null;

  // ── Feature toggles forwarded to the runner via CDP ─────────────────────
  /** Whether the test-id overlay is currently drawn. */
  showTestIds: boolean;
  /** Whether page animations are paused (CDP `Animations.disable` semantics). */
  animationsPaused: boolean;
  /** Whether the inspect-hover tool is active. Mutually exclusive with tools. */
  inspectActive: boolean;

  togglePanel: () => void;
  closePanel: () => void;
  setUrl: (url: string) => void;
  setLoadError: (msg: string | null) => void;
  resetAnnotationTools: () => void;
  setTool: (tool: Tool) => void;
  setDrawColor: (color: string) => void;
  addAnnotation: (a: AnnotationInput) => string;
  updateAnnotationNote: (id: string, note: string) => void;
  /** Attach (or replace) DOM-element metadata on a pin annotation. */
  updateAnnotationDom: (id: string, dom: AnnotationDomInfo | null) => void;
  /** Attach (or replace) DOM region metadata on a region annotation. */
  updateRegionDom: (id: string, dom: AnnotationRegionDom | null) => void;
  removeAnnotation: (id: string) => void;
  addDrawStroke: (id: string, stroke: DrawStroke) => void;
  updateDrawPage: (id: string, page: DrawPage) => void;
  clearAllAnnotations: () => void;
  toggleOverlaysVisibility: () => void;
  setBrowserPanelWidth: (w: number) => void;
  setDefaultModel: (model: string) => void;
  recordSent: (entry: SentHistoryEntry) => void;
  clearSentHistory: () => void;

  /** Open or navigate the runner-managed browser session for this panel. */
  openBrowserSession: (url: string) => Promise<void>;
  /** Close the runner-managed session and free its resources. */
  closeBrowserSession: () => Promise<void>;
  /** Close a thread-bound session for good (not just detach). */
  endBrowserSession: () => Promise<void>;
  /** Re-attach to (or detect) the browser session of a thread. */
  attachThreadSession: (threadId: string) => Promise<void>;
  /**
   * The panel's Reconnect, also run when the realtime connection comes back:
   * re-attach the thread's session, or reopen the last URL of a panel session.
   * Does nothing unless the session is disconnected.
   */
  reconnectBrowserSession: () => void;
  /** Follow the active thread: detach from another thread's session, attach to this one's. */
  syncActiveThread: (threadId: string | null) => void;
  /**
   * Show a thread's browser in the panel (the sidebar's browser icon): opens the
   * panel, which shows that thread's session once the thread is active.
   */
  showThreadBrowser: (threadId: string) => void;
  /** An agent opened its thread's session — surface it if that thread is active. */
  handleAgentOpened: (sessionId: string, threadId: string, activeThreadId: string | null) => void;
  setSessionViewport: (sessionId: string, width: number, height: number) => void;
  setSessionHostMeta: (
    sessionId: string,
    meta: {
      host: BrowserSessionHostKind | null;
      desktopInstanceId: string | null;
      targetId: string | null;
    },
  ) => void;
  /** The runner has no session for an attach attempt. */
  handleSessionNotFound: (sessionId: string) => void;
  /** Close every session and delete the persistent browser profile on the runner. */
  clearBrowserProfile: () => Promise<void>;
  setSessionController: (
    sessionId: string,
    controller: BrowserSessionController,
    takeoverRequest?: string | null,
  ) => void;
  /** Hide the agent's take-over note in this tab; the page stays with whoever drives it. */
  hideTakeoverRequest: () => void;
  setSessionDialog: (sessionId: string, dialog: BrowserSessionDialog | null) => void;
  setSessionAudio: (sessionId: string, muted: boolean) => void;
  /** Turn the session's page audio on or off. */
  setAudioMuted: (muted: boolean) => Promise<void>;
  /** Resize the session's page viewport (e.g. to a phone size and back). */
  resizeViewport: (width: number, height: number) => Promise<void>;
  /** Show an embedded tab at a device size (null: fill the panel). */
  setNativeDevice: (device: { width: number; height: number } | null) => void;
  /** Take the session over from the agent (or hand it back with `false`). */
  setUserControl: (userControls: boolean) => Promise<void>;
  /** Answer the pending dialog from the panel. */
  answerDialog: (accept: boolean, promptText?: string) => Promise<void>;
  setSessionStatus: (status: SessionStatus, error?: string | null) => void;
  toggleShowTestIds: () => void;
  toggleAnimationsPaused: () => void;
  toggleInspectActive: () => void;

  reset: () => void;
}

const WIDTH_KEY = 'browser_panel_width';
const DEFAULTS_KEY = 'browser_panel_defaults';
const HISTORY_KEY = 'browser_panel_history';
const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 320;
const HISTORY_MAX = 20;

function readInitialWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (raw != null) {
      const n = Number.parseInt(raw, 10);
      if (Number.isFinite(n)) return Math.max(MIN_WIDTH, n);
    }
  } catch {
    /* localStorage unavailable */
  }
  return DEFAULT_WIDTH;
}

/** True for a string value. */
function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** The browser panel's saved defaults. */
interface BrowserPanelDefaults {
  defaultModel: string;
}

function readDefaults(): BrowserPanelDefaults {
  try {
    const raw = localStorage.getItem(DEFAULTS_KEY);
    if (raw) {
      // SAFETY: only `defaultModel` is read, and isString checks it below; a stored `null`
      // throws on the property read and falls into the catch, which returns the default.
      const parsed = JSON.parse(raw) as Partial<BrowserPanelDefaults>;
      return {
        defaultModel: isString(parsed.defaultModel) ? parsed.defaultModel : 'sonnet',
      };
    }
  } catch {
    /* malformed — fall through */
  }
  return { defaultModel: 'sonnet' };
}

function writeDefaults(defaults: BrowserPanelDefaults) {
  try {
    localStorage.setItem(DEFAULTS_KEY, JSON.stringify(defaults));
  } catch {
    /* localStorage unavailable */
  }
}

function readHistory(): SentHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (e): e is SentHistoryEntry =>
              e &&
              typeof e.threadId === 'string' &&
              typeof e.title === 'string' &&
              typeof e.projectId === 'string' &&
              typeof e.sentAt === 'number',
          )
          .slice(0, HISTORY_MAX);
      }
    }
  } catch {
    /* malformed — fall through */
  }
  return [];
}

function writeHistory(history: SentHistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, HISTORY_MAX)));
  } catch {
    /* localStorage unavailable */
  }
}

const log = createClientLogger('browser-panel');

const newId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `bp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
};

type FreshFields = Pick<
  BrowserPanelState,
  | 'open'
  | 'url'
  | 'loadedUrl'
  | 'loadError'
  | 'tool'
  | 'drawColor'
  | 'annotations'
  | 'overlaysVisible'
  | 'sessionId'
  | 'sessionThreadId'
  | 'viewport'
  | 'nativeDevice'
  | 'controller'
  | 'takeoverRequest'
  | 'audioMuted'
  | 'dialog'
  | 'sessionStatus'
  | 'sessionError'
  | 'sessionHost'
  | 'sessionDesktopInstanceId'
  | 'sessionTargetId'
  | 'showTestIds'
  | 'animationsPaused'
  | 'inspectActive'
>;

const FRESH: FreshFields = {
  open: false,
  url: '',
  loadedUrl: null,
  loadError: null,
  tool: 'browse',
  drawColor: DRAW_COLORS[0],
  annotations: [],
  overlaysVisible: true,
  sessionId: null,
  sessionThreadId: null,
  viewport: { width: BROWSER_SESSION_VIEWPORT_WIDTH, height: BROWSER_SESSION_VIEWPORT_HEIGHT },
  nativeDevice: null,
  controller: 'agent',
  takeoverRequest: null,
  audioMuted: true,
  dialog: null,
  sessionStatus: 'idle',
  sessionError: null,
  sessionHost: null,
  sessionDesktopInstanceId: null,
  sessionTargetId: null,
  showTestIds: false,
  animationsPaused: false,
  inspectActive: false,
};

const initialDefaults = readDefaults();

/** Session fields reset when the panel lets go of a session. */
const DETACHED: Pick<
  BrowserPanelState,
  | 'tool'
  | 'inspectActive'
  | 'showTestIds'
  | 'sessionId'
  | 'sessionThreadId'
  | 'sessionStatus'
  | 'sessionError'
  | 'sessionHost'
  | 'sessionDesktopInstanceId'
  | 'sessionTargetId'
  | 'viewport'
  | 'nativeDevice'
  | 'audioMuted'
> = {
  tool: 'browse',
  inspectActive: false,
  showTestIds: false,
  sessionId: null,
  sessionThreadId: null,
  sessionStatus: 'idle',
  sessionError: null,
  sessionHost: null,
  sessionDesktopInstanceId: null,
  sessionTargetId: null,
  viewport: { width: BROWSER_SESSION_VIEWPORT_WIDTH, height: BROWSER_SESSION_VIEWPORT_HEIGHT },
  nativeDevice: null,
  audioMuted: true,
};

// Lazy-loaded so the panel's transport code stays out of the initial bundle;
// cached so every action shares one module instance.
let clientModule: Promise<typeof import('@/lib/browser-session-client')> | null = null;
let framesModule: Promise<typeof import('@/lib/browser-session-frames')> | null = null;
const loadClient = () => (clientModule ??= import('@/lib/browser-session-client'));
const loadFrames = () => (framesModule ??= import('@/lib/browser-session-frames'));

/**
 * Sessions this tab closed whose `closed` event has not arrived yet. A thread's
 * session id is the same every time, so a `closed` that arrives after the
 * panel reopened that thread's session would otherwise mark the new session
 * disconnected.
 */
/** Per session id, each close still waiting for its answer: its id and when it was sent. */
// Kept across Vite hot updates, like the store below: the old module's handlers read it too.
// SAFETY: the only writer of `hot.data.closesInFlight` is the line after it.
const closesInFlight =
  (import.meta.hot?.data?.closesInFlight as
    | Map<string, { closeId: string; sentAt: number }[]>
    | undefined) ?? new Map<string, { closeId: string; sentAt: number }[]>();
if (import.meta.hot?.data) import.meta.hot.data.closesInFlight = closesInFlight;
/**
 * How long a close without an echoed id waits for its answer (a runner from
 * before `close_id` answers without one). The runner sends nothing for a
 * session it had already dropped, and a remembered close must not swallow a
 * later, real `closed` for the same id.
 */
const OWN_CLOSE_ANSWER_MS = 15_000;

/**
 * True when `closed` for `sessionId` answers a close this tab sent. With the
 * `closeId` the runner echoes, the match is exact: another tab's close, or an
 * answer to a close this tab no longer waits for, is not taken for its own.
 * Without one, each answer accounts for the oldest close sent recently.
 */
export function takeOwnClose(sessionId: string, closeId?: string, now = Date.now()): boolean {
  const pending = closesInFlight.get(sessionId) ?? [];
  let index: number;
  if (closeId) {
    index = pending.findIndex((close) => close.closeId === closeId);
  } else {
    const fresh = pending.filter((close) => now - close.sentAt < OWN_CLOSE_ANSWER_MS);
    pending.splice(0, pending.length, ...fresh);
    index = pending.length > 0 ? 0 : -1;
  }
  if (index >= 0) pending.splice(index, 1);
  if (pending.length > 0) closesInFlight.set(sessionId, pending);
  else closesInFlight.delete(sessionId);
  return index >= 0;
}

/** The runner had no such session: none of this tab's closes for it will be answered. */
export function forgetOwnCloses(sessionId: string): void {
  closesInFlight.delete(sessionId);
}

/** Tell the runner to close or detach a session and drop its cached frame. */
async function releaseSession(sessionId: string, reason: 'user' | 'detach'): Promise<void> {
  const [{ browserSessionClient }, { clearLatestFrame }] = await Promise.all([
    loadClient(),
    loadFrames(),
  ]);
  // A detach keeps the session running and is not answered with `closed`.
  if (reason === 'user') {
    const closeId = crypto.randomUUID();
    closesInFlight.set(sessionId, [
      ...(closesInFlight.get(sessionId) ?? []),
      { closeId, sentAt: Date.now() },
    ]);
    browserSessionClient.close(sessionId, reason, closeId);
  } else {
    browserSessionClient.close(sessionId, reason);
  }
  clearLatestFrame(sessionId);
}

/** Let go of the panel's session, if any: detach a thread-bound one (never close it), close a free one. */
function releaseHeldSession(state: Pick<BrowserPanelState, 'sessionId' | 'sessionThreadId'>): void {
  if (!state.sessionId) return;
  void releaseSession(state.sessionId, state.sessionThreadId ? 'detach' : 'user');
}

/** The panel is open but holds no session (e.g. after a detach). */
function needsSession(state: Pick<BrowserPanelState, 'open' | 'sessionId'>): boolean {
  return state.open && !state.sessionId;
}

/** Panel state when it switches to `threadId`, restoring that thread's open/closed state. */
function panelStateForThread(threadId: string | null, open: boolean) {
  return open
    ? { ...DETACHED, url: '', loadedUrl: null, open, panelThreadId: threadId }
    : { ...FRESH, open, panelThreadId: threadId };
}

/** On a thread the session is the thread's (shared with its agent); otherwise a fresh id. */
function newPanelSessionId(threadId: string | null): string {
  if (threadId) return threadBrowserSessionId(threadId);
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `bp-session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function urlProtocol(url: string): string {
  return url.split(':', 1)[0] || 'unknown';
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

type SetPanelState = StoreApi<BrowserPanelState>['setState'];
type GetPanelState = StoreApi<BrowserPanelState>['getState'];

/** Panel visibility, annotation tools and the persisted width / defaults / history. */
function panelActions(set: SetPanelState, get: GetPanelState) {
  return {
    togglePanel: () => {
      const opening = !get().open;
      if (opening) {
        log.info('panel opened');
        metric('browser_panel.opened', 1, { unit: '1', type: 'sum' });
        set({ open: true });
        // On a thread, show its (agent-shared) session if it already has one.
        const { panelThreadId, sessionId } = get();
        if (panelThreadId && !sessionId) void get().attachThreadSession(panelThreadId);
      } else {
        get().closePanel();
      }
    },

    closePanel: () => {
      // Closing the panel tears down a panel-owned session (frames keep
      // streaming otherwise) and detaches from a thread-bound one.
      void get().closeBrowserSession();
      set({ ...FRESH, open: false });
    },

    setUrl: (url) => set({ url }),

    setLoadError: (msg) => set({ loadError: msg }),

    resetAnnotationTools: () => {
      const state = get();
      if (state.animationsPaused) state.toggleAnimationsPaused();
      set({
        tool: 'browse',
        inspectActive: false,
        showTestIds: false,
      });
    },

    setTool: (tool) => set({ tool }),

    setDrawColor: (drawColor) => set({ drawColor }),

    addAnnotation: (a) => {
      const id = newId();
      log.debug('annotation added', { kind: a.kind, id });
      metric('browser_panel.annotation_added', 1, {
        unit: '1',
        type: 'sum',
        attributes: { kind: a.kind },
      });
      set((state) => ({
        annotations: [...state.annotations, { ...a, id }],
      }));
      return id;
    },

    updateAnnotationNote: (id, note) =>
      set((state) => ({
        annotations: state.annotations.map((a) => (a.id === id ? { ...a, note } : a)),
      })),

    updateAnnotationDom: (id, dom) =>
      set((state) => ({
        annotations: state.annotations.map((a) =>
          a.id === id && a.kind === 'pin' ? { ...a, dom: dom ?? undefined } : a,
        ),
      })),

    updateRegionDom: (id, dom) =>
      set((state) => ({
        annotations: state.annotations.map((a) =>
          a.id === id && a.kind === 'region' ? { ...a, dom: dom ?? undefined } : a,
        ),
      })),

    removeAnnotation: (id) =>
      set((state) => ({
        annotations: state.annotations.filter((a) => a.id !== id),
      })),

    addDrawStroke: (id, stroke) =>
      set((state) => ({
        annotations: state.annotations.map((a) =>
          a.id === id && a.kind === 'draw' ? { ...a, strokes: [...a.strokes, stroke] } : a,
        ),
      })),

    updateDrawPage: (id, page) =>
      set((state) => ({
        annotations: state.annotations.map((a) =>
          a.id === id && a.kind === 'draw' ? { ...a, page } : a,
        ),
      })),

    clearAllAnnotations: () => {
      log.info('clear all annotations');
      set({ annotations: [] });
    },

    toggleOverlaysVisibility: () => set((state) => ({ overlaysVisible: !state.overlaysVisible })),

    setBrowserPanelWidth: (w) => {
      const max =
        typeof window !== 'undefined' ? Math.floor(window.innerWidth * 0.8) : MIN_WIDTH * 4;
      const clamped = Math.max(MIN_WIDTH, Math.min(w, max));
      try {
        localStorage.setItem(WIDTH_KEY, String(clamped));
      } catch {
        /* localStorage unavailable */
      }
      set({ browserPanelWidth: clamped });
    },

    setDefaultModel: (model) => {
      writeDefaults({ defaultModel: model });
      set({ defaultModel: model });
    },

    recordSent: (entry) => {
      const next = [entry, ...get().sentHistory.filter((e) => e.threadId !== entry.threadId)].slice(
        0,
        HISTORY_MAX,
      );
      writeHistory(next);
      set({ sentHistory: next });
    },

    clearSentHistory: () => {
      writeHistory([]);
      set({ sentHistory: [] });
    },
  } satisfies Partial<BrowserPanelState>;
}

/** Opening, closing and attaching the panel's browser session, per thread. */
function sessionLifecycleActions(set: SetPanelState, get: GetPanelState) {
  return {
    openBrowserSession: async (url: string) => {
      const state = get();
      // If we already have a session, just navigate it (the runner handles the
      // open→navigate fall-through too, but going through the dedicated client
      // method gives us cleaner WS traffic).
      if (state.sessionId && state.sessionStatus === 'ready') {
        const { browserSessionClient } = await loadClient();
        browserSessionClient.navigate(state.sessionId, url);
        set({ loadedUrl: url, loadError: null });
        return;
      }

      // On a thread (the one the panel follows), the session is the thread's — shared with its agent.
      const threadId = state.sessionThreadId ?? state.panelThreadId ?? null;
      const sessionId = state.sessionId ?? newPanelSessionId(threadId);

      set({
        sessionId,
        sessionThreadId: threadId,
        sessionStatus: 'spawning',
        sessionError: null,
        loadedUrl: url,
        loadError: null,
      });

      metric('browser_panel.url_loaded', 1, {
        unit: '1',
        type: 'sum',
        attributes: { protocol: urlProtocol(url) },
      });

      try {
        const { browserSessionClient } = await loadClient();
        browserSessionClient.open(sessionId, url);
      } catch (error) {
        if (get().sessionId !== sessionId) return;
        get().setSessionStatus('disconnected', errorMessage(error));
      }
    },

    closeBrowserSession: async () => {
      const { sessionId, sessionThreadId } = get();
      if (!sessionId) return;
      await releaseSession(sessionId, sessionThreadId ? 'detach' : 'user');
      set({ ...DETACHED });
    },

    endBrowserSession: async () => {
      const { sessionId } = get();
      if (!sessionId) return;
      await releaseSession(sessionId, 'user');
      set({ ...DETACHED, url: '', loadedUrl: null });
    },

    attachThreadSession: async (threadId) => {
      const sessionId = threadBrowserSessionId(threadId);
      // Controller and dialog start from defaults; `ready` restates the real ones.
      set({
        sessionId,
        sessionThreadId: threadId,
        // Not 'spawning': the thread may have no session, and the session's
        // controls must not flash before the runner answers `not_found`.
        sessionStatus: 'attaching',
        sessionError: null,
        tool: 'browse',
        inspectActive: false,
        showTestIds: false,
        controller: 'agent',
        takeoverRequest: null,
        dialog: null,
      });
      try {
        const { browserSessionClient } = await loadClient();
        // Empty URL = attach only: the runner re-sends `ready` or replies `not_found`.
        browserSessionClient.open(sessionId, '');
      } catch (error) {
        if (get().sessionId === sessionId)
          get().setSessionStatus(
            'disconnected',
            error instanceof Error ? error.message : String(error),
          );
      }
    },

    reconnectBrowserSession: () => {
      const state = get();
      if (state.sessionStatus !== 'disconnected') return;
      // A thread's session is the agent's page: attach, never navigate it.
      const threadId = state.sessionThreadId ?? state.panelThreadId;
      if (threadId) {
        void get().attachThreadSession(threadId);
        return;
      }
      if (state.loadedUrl) void get().openBrowserSession(state.loadedUrl);
    },

    syncActiveThread: (threadId) => {
      const state = get();
      if (state.panelThreadId === threadId) {
        if (threadId && needsSession(state)) void get().attachThreadSession(threadId);
        return;
      }
      // Another thread: let go of this one's session (detach — never close — a
      // thread-bound one) and show the new thread's. The panel stays open or
      // closed as it was: the docks do not change with the selection.
      releaseHeldSession(state);
      set(panelStateForThread(threadId, state.open));
      if (state.open && threadId) void get().attachThreadSession(threadId);
    },

    showThreadBrowser: (threadId) => {
      const state = get();
      if (state.panelThreadId === threadId) {
        if (!state.open) get().togglePanel();
        return;
      }
      // Another thread: open the panel now; it shows that thread's session
      // when the thread becomes active (`syncActiveThread`).
      if (!state.open) set({ open: true });
    },

    handleAgentOpened: (sessionId, threadId, activeThreadId) => {
      if (threadId !== activeThreadId) return;
      const state = get();
      if (state.sessionId === sessionId) return;
      releaseHeldSession(state);
      log.info('agent opened browser on active thread — attaching', { threadId });
      set({
        ...DETACHED,
        open: true,
        panelThreadId: threadId,
      });
      void get().attachThreadSession(threadId);
    },
  } satisfies Partial<BrowserPanelState>;
}

/** Runner session events and the user's controls on a live session. */
function sessionControlActions(set: SetPanelState, get: GetPanelState) {
  return {
    setSessionViewport: (sessionId, width, height) => {
      if (get().sessionId !== sessionId) return;
      set({ viewport: { width, height } });
    },

    setSessionHostMeta: (sessionId, meta) => {
      if (get().sessionId !== sessionId) return;
      set({
        sessionHost: meta.host,
        sessionDesktopInstanceId: meta.desktopInstanceId,
        sessionTargetId: meta.targetId,
      });
    },

    handleSessionNotFound: (sessionId) => {
      if (get().sessionId !== sessionId) return;
      set({ ...DETACHED });
    },

    setSessionController: (sessionId, controller, takeoverRequest = null) => {
      if (get().sessionId !== sessionId) return;
      if (controller !== 'user') get().resetAnnotationTools();
      set({ controller, takeoverRequest });
    },

    hideTakeoverRequest: () => set({ takeoverRequest: null }),

    setSessionDialog: (sessionId, dialog) => {
      if (get().sessionId !== sessionId) return;
      set({ dialog });
    },

    setSessionAudio: (sessionId, muted) => {
      if (get().sessionId !== sessionId) return;
      set({ audioMuted: muted });
    },

    setAudioMuted: async (muted) => {
      const { sessionId } = get();
      if (!sessionId) return;
      const { browserSessionClient } = await loadClient();
      browserSessionClient.input(sessionId, { kind: 'audio', muted });
      metric('browser_panel.audio_toggled', 1, {
        unit: '1',
        type: 'sum',
        attributes: { muted: String(muted) },
      });
    },

    resizeViewport: async (width, height) => {
      const { sessionId } = get();
      if (!sessionId) return;
      const { browserSessionClient } = await loadClient();
      // The runner answers with `browser-session:viewport`, which updates `viewport`.
      browserSessionClient.input(sessionId, { kind: 'viewport', width, height });
      metric('browser_panel.viewport_resized', 1, {
        unit: '1',
        type: 'sum',
        attributes: { size: `${width}x${height}` },
      });
    },

    setNativeDevice: (device) => {
      set({ nativeDevice: device });
      metric('browser_panel.native_device', 1, {
        unit: '1',
        type: 'sum',
        attributes: { size: device ? `${device.width}x${device.height}` : 'fill' },
      });
    },

    setUserControl: async (userControls) => {
      const { sessionId } = get();
      if (!sessionId) return;
      const { browserSessionClient } = await loadClient();
      if (!userControls) get().resetAnnotationTools();
      browserSessionClient.input(sessionId, {
        kind: userControls ? 'takeControl' : 'releaseControl',
      });
      metric('browser_panel.control_changed', 1, {
        unit: '1',
        type: 'sum',
        attributes: { controller: userControls ? 'user' : 'agent' },
      });
    },

    answerDialog: async (accept, promptText) => {
      const { sessionId } = get();
      if (!sessionId) return;
      const { browserSessionClient } = await loadClient();
      browserSessionClient.input(sessionId, { kind: 'dialog', accept, promptText });
      set({ dialog: null });
    },

    clearBrowserProfile: async () => {
      const { sessionId } = get();
      const { browserSessionClient } = await loadClient();
      browserSessionClient.close(sessionId ?? 'browser-profile', 'clear-profile');
      if (sessionId) {
        const { clearLatestFrame } = await loadFrames();
        clearLatestFrame(sessionId);
      }
      metric('browser_panel.profile_cleared', 1, { unit: '1', type: 'sum' });
      set({ ...DETACHED, url: '', loadedUrl: null });
    },

    setSessionStatus: (status, error = null) =>
      set((state) => ({
        sessionStatus: status,
        // A session that became ready has no error: an older failed open
        // must not stay painted over the live page.
        sessionError: status === 'ready' ? null : (error ?? state.sessionError),
      })),

    toggleShowTestIds: () => set((state) => ({ showTestIds: !state.showTestIds })),

    toggleAnimationsPaused: () => {
      const next = !get().animationsPaused;
      set({ animationsPaused: next });

      const { sessionId } = get();
      if (!sessionId) return;
      void loadClient().then(({ browserSessionClient }) => {
        browserSessionClient
          .execute(
            sessionId,
            next
              ? 'document.getAnimations().forEach(a => a.pause())'
              : 'document.getAnimations().forEach(a => a.play())',
          )
          .catch(() => {});
      });
    },

    toggleInspectActive: () => set((state) => ({ inspectActive: !state.inspectActive })),

    reset: () => set({ ...FRESH, open: false, panelThreadId: undefined }),
  } satisfies Partial<BrowserPanelState>;
}

// Kept across Vite hot updates: with a second copy, the realtime handlers told the old
// one that the session was ready and the panel stayed on "Spawning Chrome…".
export const useBrowserPanelStore = createHotStore<BrowserPanelState>(import.meta.hot?.data)(
  {
    ...FRESH,
    panelThreadId: undefined,
    browserPanelWidth: readInitialWidth(),
    defaultModel: initialDefaults.defaultModel,
    sentHistory: readHistory(),
  },
  (set, get) => ({
    ...panelActions(set, get),
    ...sessionLifecycleActions(set, get),
    ...sessionControlActions(set, get),
  }),
);
