/**
 * The browser session record and its constants: what one session (one tab in
 * the user's Chromium) holds, and how a new one starts.
 */

import { EventEmitter } from 'events';
import { readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import type { ChromeSession, WindowInsets } from '@funny/core/chrome';
import {
  cssSelector,
  detectFrameworkComponent,
  extractElementInfo,
  pickStyles,
} from '@funny/shared/dom/extract';
import type { Page } from 'playwright';

import {
  profileDirFor,
  type BrowserProfileKind,
  type BrowserTab,
} from '../browser-automation/browser-host.js';
import type { BrowserHostLike } from '../browser-automation/embedded-browser-host.js';
import type { ViewportRecorder } from '../browser-automation/recorder.js';
import { RefGenerations } from '../browser-automation/snapshot-refs.js';
import type { AgentBrowserSession } from '../browser-engine/agent-browser-engine.js';
import { clearDownloads, DownloadRecords } from './downloads.js';
import {
  DEFAULT_STREAM_SETTINGS,
  type ScreencastPlan,
  type StreamSettings,
} from './stream-settings.js';

export const NS = 'browser-session';
export const BASE_PORT = 9300; // test-runner uses 9223; keep us out of that range
export const MAX_SESSIONS = 8; // tabs per runner
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const HEARTBEAT_TIMEOUT_MS = 90_000;
/** Keep Chromium warm briefly after its last tab closes. */
export const HOST_GRACE_MS = 30_000;
// Keep in sync with packages/client/src/lib/browser-session-viewport.ts
export const VIEWPORT_WIDTH = 1920;
export const VIEWPORT_HEIGHT = 1080;
/** Default viewport for embedded desktop tabs before any panel has shown them. */
const EMBEDDED_DEFAULT_VIEWPORT_WIDTH = 1280;
const EMBEDDED_DEFAULT_VIEWPORT_HEIGHT = 800;
export const MAX_CONSOLE_ERRORS = 20;

/**
 * Per-session inspect helpers — injected into Runtime.evaluate calls.
 *
 * Source of truth: `@funny/shared/dom/extract`. We serialize the TS functions
 * with `Function.prototype.toString()` (Bun strips type annotations, returning
 * post-transpile JS) and wrap them in an IIFE that exposes them as window
 * globals. The same code runs in the client (iframe path) via direct import —
 * eliminating drift between the two paths.
 */
export const INSPECT_HELPERS = `
(() => {
  if (window.__funnyInspectInstalled) return;
  window.__funnyInspectInstalled = true;
  ${cssSelector.toString()}
  ${pickStyles.toString()}
  ${detectFrameworkComponent.toString()}
  ${extractElementInfo.toString()}
  window.__funnyCssSelector = cssSelector;
  window.__funnyPickStyles = pickStyles;
  window.__funnyDetectFramework = detectFrameworkComponent;
  window.__funnyElementInfo = extractElementInfo;
})();
`.trim();

export type BrowserController = 'agent' | 'user';

/** A JavaScript dialog waiting for an answer from the agent or the user. */
export interface PendingDialog {
  type: string;
  message: string;
  defaultValue: string;
  /** Accept (with the prompt's text) or dismiss it, through the engine that saw it. */
  answer(accept: boolean, promptText?: string): Promise<void>;
}

/** A session's tab in the Playwright engine's browser host. */
export interface PlaywrightBackend {
  kind: 'playwright';
  host: BrowserHostLike;
  tab: BrowserTab;
  /** Background tabs left behind when the session followed a popup. */
  backgroundTabs: BrowserTab[];
}

/** A session's tab in an agent-browser daemon (openspec `agent-browser-engine`). */
export interface AgentBrowserBackend {
  kind: 'agent-browser';
  session: AgentBrowserSession;
}

/** Where a session's tab lives: the engine the runner was started with (D9). */
export type SessionBackend = PlaywrightBackend | AgentBrowserBackend;

export interface BrowserSession {
  sessionId: string;
  userId: string;
  /** Set for thread-bound sessions. */
  threadId: string | null;
  owner: 'panel' | 'thread';
  profile: BrowserProfileKind;
  url: string;
  backend: SessionBackend;
  /** Panel-side CDP client; `null` only while (re)attaching or after close. */
  chromeSession: ChromeSession | null;
  /** The browser UI around the page, measured by the first client and reused by every re-attach. */
  windowInsets: WindowInsets | null;
  viewport: { width: number; height: number };
  lastHeartbeat: number;
  panelAttached: boolean;
  lastAgentActivity: number;
  /** When the user last acted on the page from the panel (navigation, input). */
  lastUserActivity: number;
  /**
   * When the user last drove the page (click, key, scroll, navigation, Take
   * over); a mouse move or a resize is not driving (`control.ts`).
   */
  lastUserAction: number;
  controller: BrowserController;
  /** Page audio is held muted until the user unmutes it (see `page-audio.ts`). */
  audioMuted: boolean;
  refs: RefGenerations;
  /** The open JavaScript dialog; the page is frozen until it is answered. */
  pendingDialog: PendingDialog | null;
  /** Active viewport recording, if any. */
  recorder: ViewportRecorder | null;
  /** The frame quality the panel chose and the size it shows frames at. */
  stream: StreamSettings;
  /** The screencast settings in effect, so an unchanged plan does not restart it. */
  screencastPlan: ScreencastPlan | null;
  /** Session-local signals (`dialog`) that in-flight agent actions wait on. */
  signals: EventEmitter;
  consoleErrors: string[];
  /** This session's downloads and what its agent has not heard about yet. */
  downloads: DownloadRecords;
  /** Serialises panel input and agent actions on this tab. */
  queue: Promise<unknown>;
}

export interface OpenSessionOptions {
  threadId?: string | null;
  profile?: BrowserProfileKind;
  origin: 'panel' | 'agent';
  /** A read-only thread's session (agent-browser engine: action policy, downloads refused). */
  readOnly?: boolean;
}

/** The JSON value CDP returns for a page evaluation (`returnByValue`). */
export type PageValue = Awaited<ReturnType<ChromeSession['execute']>>;

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function newSessionRecord(init: {
  sessionId: string;
  userId: string;
  threadId: string | null;
  profile: BrowserProfileKind;
  url: string;
  backend: SessionBackend;
  origin: OpenSessionOptions['origin'];
}): BrowserSession {
  const now = Date.now();
  return {
    sessionId: init.sessionId,
    userId: init.userId,
    threadId: init.threadId,
    owner: init.threadId ? 'thread' : 'panel',
    profile: init.profile,
    url: init.url || 'about:blank',
    backend: init.backend,
    chromeSession: null,
    windowInsets: null,
    viewport:
      hostKindOf(init) === 'embedded'
        ? { width: EMBEDDED_DEFAULT_VIEWPORT_WIDTH, height: EMBEDDED_DEFAULT_VIEWPORT_HEIGHT }
        : { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
    lastHeartbeat: now,
    panelAttached: init.origin === 'panel',
    lastAgentActivity: init.origin === 'agent' ? now : 0,
    lastUserActivity: init.origin === 'panel' ? now : 0,
    lastUserAction: init.origin === 'panel' ? now : 0,
    // Whoever opened the tab drives it first; after that, control follows
    // whoever acts (`control.ts`).
    controller: init.origin === 'agent' ? 'agent' : 'user',
    audioMuted: true,
    downloads: new DownloadRecords(),
    refs: new RefGenerations(),
    pendingDialog: null,
    recorder: null,
    stream: DEFAULT_STREAM_SETTINGS,
    screencastPlan: null,
    signals: new EventEmitter(),
    consoleErrors: [],
    queue: Promise.resolve(),
  };
}

/** The session's panel CDP client; a missing one means the session is gone. */
export function chromeOf(s: BrowserSession): ChromeSession {
  if (!s.chromeSession) throw new Error('no-session');
  return s.chromeSession;
}

/** Where the session's browser runs: the desktop app's (`embedded`) or one the runner started. */
export function hostKindOf(s: Pick<BrowserSession, 'backend'>): 'embedded' | 'headless' {
  if (s.backend.kind === 'playwright') return s.backend.host.kind;
  return s.backend.session.mode;
}

/** The CDP target id of the tab the session shows. */
export function activeTargetId(s: Pick<BrowserSession, 'backend'>): string {
  return s.backend.kind === 'playwright'
    ? s.backend.tab.targetId
    : (s.backend.session.targetId ?? '');
}

/** Every tab target the session holds (its active tab and the popups behind it). */
export function sessionTargetIds(s: Pick<BrowserSession, 'backend'>): string[] {
  if (s.backend.kind === 'agent-browser') return [activeTargetId(s)];
  return [s.backend.tab, ...s.backend.backgroundTabs].map((tab) => tab.targetId);
}

/**
 * The session's Playwright backend. A tool not yet ported to the agent-browser
 * engine fails here with `browser-unavailable` (openspec `agent-browser-engine`,
 * task group 5) rather than acting on another browser.
 */
export function playwrightOf(s: Pick<BrowserSession, 'backend'>): PlaywrightBackend {
  if (s.backend.kind === 'playwright') return s.backend;
  throw new Error(
    'browser-unavailable: this browser tool is not available on the agent-browser engine yet.',
  );
}

/** The Playwright page of the session's active tab (see `playwrightOf`). */
export function pageOf(s: Pick<BrowserSession, 'backend'>): Page {
  return playwrightOf(s).tab.page;
}

/** Host metadata carried by `browser-session:ready` and `browser-session:agent-opened`. */
export function sessionHostMeta(s: BrowserSession) {
  return {
    host: hostKindOf(s),
    desktopInstanceId:
      s.backend.kind === 'playwright'
        ? s.backend.host.desktopInstanceId
        : (s.backend.session.desktopInstanceId ?? undefined),
    targetId: activeTargetId(s),
  };
}

/** Clear the active host's persistent browser profile (embedded desktop or headless dir). */
export async function clearHostBrowserProfile(
  activeHost: BrowserHostLike | null,
  userId: string,
  shutdownHost: () => Promise<void>,
): Promise<'embedded' | 'headless'> {
  // Clearing the profile also clears the user's downloads (openspec `browser-downloads`).
  await clearDownloads(userId);
  if (activeHost?.kind === 'embedded' && activeHost.clearProfile) {
    await activeHost.clearProfile();
    await shutdownHost();
    return 'embedded';
  }
  await shutdownHost();
  await rm(profileDirFor(userId), { recursive: true, force: true });
  return 'headless';
}

/** Remove temp profiles left by the pre-host process-per-session model. */
export async function removeLegacyTempProfiles(): Promise<void> {
  const root = tmpdir();
  const entries = await readdir(root).catch((): string[] => []);
  await Promise.all(
    entries
      .filter((e) => e.startsWith('funny-browser-'))
      .map((e) => rm(join(root, e), { recursive: true, force: true }).catch(() => {})),
  );
}
