/**
 * Browser annotator panel — runner-managed Chromium sessions.
 *
 * The runner spawns one Chromium subprocess per active panel session,
 * connects via CDP (`@funny/core/chrome` `ChromeSession`), and streams JPEG
 * frames back to the panel. Inputs go runner → CDP (`dispatchMouseEvent` etc.)
 * and DOM inspection requests go through a request/response pair keyed by
 * `requestId`.
 *
 * See: openspec/changes/browser-panel-cdp-runtime/
 */
import type { StreamQuality } from '../stream-quality.js';

// ─── Client → runner messages ──────────────────────────────────────────────

export interface WSBrowserSessionOpenData {
  sessionId: string;
  url: string;
}

export interface WSBrowserSessionNavigateData {
  sessionId: string;
  url: string;
}

export type BrowserSessionInputKind =
  | 'mouseMove'
  | 'mouseDown'
  | 'mouseUp'
  | 'wheel'
  | 'keyDown'
  | 'keyUp'
  /** Paste `text`, read from the clipboard of the user's own machine, into the page. */
  | 'paste'
  /** Shared control: the user takes the session over from the agent. */
  | 'takeControl'
  /** Shared control: the user hands the session back to the agent. */
  | 'releaseControl'
  /** Answer the pending JavaScript dialog (`accept`, optional `promptText`). */
  | 'dialog'
  /** Turn the page's audio on or off (`muted`). Sessions start muted. */
  | 'audio'
  /** Resize the page viewport from the panel (`width`, `height`), e.g. to a phone size. */
  | 'viewport'
  /**
   * The frame stream's quality and the size the panel shows it at
   * (`streamQuality`, `displayWidth`, `displayHeight`), so the runner sends
   * frames no larger than they are shown.
   */
  | 'stream';

export interface WSBrowserSessionInputData {
  sessionId: string;
  kind: BrowserSessionInputKind;
  x?: number;
  y?: number;
  button?: 'left' | 'middle' | 'right';
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  /** Mouse buttons held during a move (`MouseEvent.buttons` bitmask) — drags and selections. */
  buttons?: number;
  /** For key events. */
  key?: string;
  code?: string;
  /** For key events, the text the key types; for `paste`, the pasted text. */
  text?: string;
  /** CDP modifiers bitmask (1=Alt, 2=Ctrl, 4=Meta, 8=Shift); mouse events carry it too. */
  modifiers?: number;
  /**
   * `KeyboardEvent.keyCode` — Chrome needs it as `windowsVirtualKeyCode` to
   * act on non-text keys (arrows, Shift, Backspace, Tab…).
   */
  keyCode?: number;
  /** `KeyboardEvent.location` (left/right Shift, numpad). */
  location?: number;
  /** For `dialog`: accept (true) or dismiss (false). */
  accept?: boolean;
  /** For `dialog` on a `prompt()`: the text to answer with. */
  promptText?: string;
  /** For `audio`: mute (true) or unmute (false) the page. */
  muted?: boolean;
  /** For `viewport`: the new page viewport size in CSS pixels. */
  width?: number;
  height?: number;
  /**
   * For `stream`: the chosen quality. For the browser, `auto` is the panel's
   * size on screen (in device pixels), at most the viewport; `high` the
   * viewport's own size, sharper and heavier; `saver` half of `auto`, a lower
   * JPEG quality and every other frame. A recording always streams at `high`.
   */
  streamQuality?: StreamQuality;
  /** For `stream`: the panel's canvas size on screen, in device pixels. */
  displayWidth?: number;
  displayHeight?: number;
}

export interface WSBrowserSessionInspectAtData {
  sessionId: string;
  requestId: string;
  x: number;
  y: number;
}

export interface WSBrowserSessionInspectRectData {
  sessionId: string;
  requestId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WSBrowserSessionScreenshotData {
  sessionId: string;
  requestId: string;
}

export interface WSBrowserSessionExecuteData {
  sessionId: string;
  requestId: string;
  expression: string;
}

/**
 * Page-level navigation actions that need CDP-domain APIs (not page JS): back,
 * forward and reload all use `Page.navigateToHistoryEntry` / `Page.reload`.
 * The page can shadow `window.history.back` or block popstate, so going
 * through `Runtime.evaluate('history.back()')` is unreliable.
 */
export type BrowserSessionNavAction = 'back' | 'forward' | 'reload';

export interface WSBrowserSessionNavData {
  sessionId: string;
  requestId: string;
  action: BrowserSessionNavAction;
}

export interface WSBrowserSessionHeartbeatData {
  sessionId: string;
}

/**
 * Client close reasons. `'detach'` only disconnects the panel from a
 * thread-bound session (the session keeps running for the agent);
 * `'clear-profile'` closes every session of the user and deletes the
 * persistent browser profile.
 */
export type BrowserSessionCloseRequestReason =
  | 'user'
  | 'unmount'
  | 'navigation'
  | 'detach'
  | 'clear-profile';

export interface WSBrowserSessionCloseData {
  sessionId: string;
  /** Optional client-supplied reason; defaults to `'user'` on the runner side. */
  reason?: BrowserSessionCloseRequestReason;
  /** Client-chosen id of this close, echoed in the `closed` that answers it. */
  closeId?: string;
}

/**
 * Thread-bound sessions use a deterministic id so the panel can attach to the
 * session an agent opened (and re-attach after a reload) without a lookup.
 */
const THREAD_SESSION_PREFIX = 'thread:';

export function threadBrowserSessionId(threadId: string): string {
  return `${THREAD_SESSION_PREFIX}${threadId}`;
}

/** Thread id of a thread-bound session id, or `null` for panel-owned ids. */
export function threadIdFromBrowserSessionId(sessionId: string): string | null {
  return sessionId.startsWith(THREAD_SESSION_PREFIX)
    ? sessionId.slice(THREAD_SESSION_PREFIX.length) || null
    : null;
}

// ─── Runner → client messages ──────────────────────────────────────────────

export type BrowserSessionHostKind = 'embedded' | 'headless';

export interface WSBrowserSessionReadyData {
  sessionId: string;
  /** Echoed back so the client can confirm the URL the runner is on. */
  url: string;
  /** Set for thread-bound sessions. */
  threadId?: string;
  /** Page viewport in CSS pixels; the panel maps input coordinates to it. */
  viewport?: { width: number; height: number };
  /** Which browser host owns this session (`embedded` desktop tab or `headless` Chromium). */
  host?: BrowserSessionHostKind;
  /** Hosting desktop app instance id when `host === 'embedded'`. */
  desktopInstanceId?: string;
  /** CDP target id of the active tab (used by the hosting desktop app for native placement). */
  targetId?: string;
}

/** An agent opened (or navigated) its thread's session — the panel may attach. */
export interface WSBrowserSessionAgentOpenedData {
  sessionId: string;
  threadId: string;
  url: string;
  host?: BrowserSessionHostKind;
  desktopInstanceId?: string;
  targetId?: string;
}

/** Who drives the session right now; the agent's page-changing tools wait while it is `user`. */
export type BrowserSessionController = 'agent' | 'user';

export interface WSBrowserSessionControllerData {
  sessionId: string;
  threadId?: string;
  controller: BrowserSessionController;
  /** Why the agent asked the user to take the page; absent when it did not. */
  takeoverRequest?: string;
}

/** A JavaScript dialog is waiting for an answer (`dialog: null` once answered). */
export interface WSBrowserSessionDialogData {
  sessionId: string;
  threadId?: string;
  dialog: { type: string; message: string; defaultValue?: string } | null;
}

/** The session's page viewport changed (e.g. the agent resized it). */
export interface WSBrowserSessionViewportData {
  sessionId: string;
  threadId?: string;
  width: number;
  height: number;
}

/** The session's page changed (link, redirect, agent action, popup): the panel's URL bar follows. */
export interface WSBrowserSessionNavigatedData {
  sessionId: string;
  threadId?: string;
  url: string;
}

/** What became of a browser session download (openspec `browser-downloads`). */
export type BrowserSessionDownloadOutcome = 'in-progress' | 'completed' | 'canceled' | 'failed';

/**
 * A download of the session's page started or ended. The file stays on the
 * runner: the panel fetches a completed one by `id`, never by path.
 */
export interface WSBrowserSessionDownloadData {
  sessionId: string;
  threadId?: string;
  id: string;
  name: string;
  bytes: number;
  outcome: BrowserSessionDownloadOutcome;
  reason?: string;
  startedAt: number;
  endedAt?: number;
}

/** The session's page audio was turned on or off. */
export interface WSBrowserSessionAudioData {
  sessionId: string;
  threadId?: string;
  muted: boolean;
}

/** What the agent's pointer does at a point: move there, or press there. */
export type BrowserSessionPointerKind = 'move' | 'click' | 'down' | 'up';

/**
 * Where the agent's mouse goes, in page viewport pixels. The screencast never
 * shows a cursor, so the panel draws one from these.
 */
export interface WSBrowserSessionPointerData {
  sessionId: string;
  threadId?: string;
  x: number;
  y: number;
  kind: BrowserSessionPointerKind;
}

/** What the agent does in the page, so the panel can show it. */
export type BrowserSessionAgentActionKind =
  | 'click'
  | 'double_click'
  | 'hover'
  | 'type'
  | 'fill'
  | 'select'
  | 'press'
  | 'scroll'
  | 'drag'
  | 'upload'
  | 'screenshot';

/**
 * One agent action, in page viewport pixels. `x`/`y` is where it happens
 * (absent for an action on the whole page), `toX`/`toY` where a drag ends,
 * `deltaX`/`deltaY` how far a scroll moves, `detail` a short label (the key
 * pressed, the options selected, the file count).
 */
export interface BrowserSessionAgentAction {
  kind: BrowserSessionAgentActionKind;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  detail?: string;
}

/** `browser-session:agent-action`: the panel draws the action over the screencast. */
export interface WSBrowserSessionAgentActionData extends BrowserSessionAgentAction {
  sessionId: string;
  threadId?: string;
}

export interface WSBrowserSessionFrameData {
  sessionId: string;
  /** base64-encoded JPEG payload from CDP `Page.screencastFrame`. */
  data: string;
  timestamp: number;
}

export interface WSBrowserSessionResultData {
  sessionId: string;
  requestId: string;
  ok: boolean;
  /** Present when `ok === true`. */
  value?: unknown;
  /** Present when `ok === false`. */
  error?: string;
}

export interface WSBrowserSessionConsoleData {
  sessionId: string;
  level: string;
  text: string;
  url?: string;
  line?: number;
  column?: number;
  timestamp: number;
}

export interface WSBrowserSessionErrorData {
  sessionId: string;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
  timestamp: number;
}

export type BrowserSessionClosedReason =
  | 'user'
  | 'heartbeat'
  | 'error'
  | 'runner_shutdown'
  | 'too_many_sessions'
  /**
   * Thread-bound session closed on its own: its thread's agent had stopped and
   * nobody used it (no agent call, no user action on the page) for too long.
   */
  | 'idle'
  /** The session's thread was deleted or archived. */
  | 'thread_deleted'
  /** Attach attempt (`open` with an empty URL) for a session that does not exist. */
  | 'not_found';

export interface WSBrowserSessionClosedData {
  sessionId: string;
  reason: BrowserSessionClosedReason;
  threadId?: string;
  /** Free-text detail for `'error'` reasons. */
  message?: string;
  /** The `closeId` of the client close this answers, when one caused it. */
  closeId?: string;
}
