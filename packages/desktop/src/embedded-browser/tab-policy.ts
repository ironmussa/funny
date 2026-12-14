import { basename, join } from 'node:path';

import type { BrowserBoundsRect } from '../ipc-channels.js';

export const DEFAULT_TAB_SIZE = { width: 1280, height: 800 } as const;
const OFFSCREEN_MARGIN = 200;

/**
 * Build a regular Chrome User-Agent matching the bundled Chromium major version,
 * without any `Electron/` or `funny` token (spec: Embedded profiles and user agent).
 */
function platformUserAgentToken(platform: NodeJS.Platform): string {
  switch (platform) {
    case 'darwin':
      return 'Macintosh; Intel Mac OS X 10_15_7';
    case 'win32':
      return 'Windows NT 10.0; Win64; x64';
    default:
      return 'X11; Linux x86_64';
  }
}

export function buildChromeUserAgent(
  chromeVersion: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const major = chromeVersion.split('.')[0]?.replace(/[^0-9]/g, '') || '130';
  return `Mozilla/5.0 (${platformUserAgentToken(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Persistent Electron session partition for a funny user, isolated from
 * funny's own client window session and from the runner's headless profile.
 */
export function persistentPartitionForUser(userId: string): string {
  const safe = userId.replace(/[^A-Za-z0-9_-]/g, '_') || 'default';
  return `persist:funny-browser-${safe}`;
}

/**
 * Ephemeral (in-memory) Electron session partition for `browser.newContext()`.
 * Omitting the `persist:` prefix ensures cookies and storage are discarded
 * when the context closes and never leak to persistent sessions.
 */
export function ephemeralPartitionForContext(contextId: string): string {
  const safe = contextId.replace(/[^A-Za-z0-9_-]/g, '_') || 'ephemeral';
  return `funny-ephemeral-${safe}`;
}

/**
 * Scale CSS-pixel viewport bounds by `webFrame.getZoomFactor()` into native
 * window DIP coordinates for `WebContentsView.setBounds`.
 */
export function scaleCssBoundsForZoom(
  rect: BrowserBoundsRect | null,
  zoomFactor: number,
): BrowserBoundsRect | null {
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  return {
    x: Math.round(rect.x * factor),
    y: Math.round(rect.y * factor),
    width: Math.max(1, Math.round(rect.width * factor)),
    height: Math.max(1, Math.round(rect.height * factor)),
  };
}

/**
 * Compute native bounds for a WebContentsView.
 *
 * When a tab is not shown (`shownRect === null`), it stays visible at its last
 * known size (or 1280x800 if never shown) placed outside the window's content
 * area (negative x), because `setVisible(false)` stops painting frames in
 * Electron 45 and causes background screenshots to time out.
 */
export function computeTabBounds(
  shownRect: BrowserBoundsRect | null,
  lastRect: BrowserBoundsRect | null,
): BrowserBoundsRect {
  if (shownRect && shownRect.width > 0 && shownRect.height > 0) {
    return {
      x: Math.round(shownRect.x),
      y: Math.round(shownRect.y),
      width: Math.round(shownRect.width),
      height: Math.round(shownRect.height),
    };
  }
  const width = Math.max(1, Math.round(lastRect?.width ?? DEFAULT_TAB_SIZE.width));
  const height = Math.max(1, Math.round(lastRect?.height ?? DEFAULT_TAB_SIZE.height));
  return {
    x: -(width + OFFSCREEN_MARGIN),
    y: 0,
    width,
    height,
  };
}

/**
 * Resolve a safe download path inside `downloadDir`, stripping any directory
 * traversal segments from the suggested filename.
 */
export function resolveDownloadTargetPath(downloadDir: string, suggestedFilename: string): string {
  const safeName = basename(suggestedFilename.replace(/\\/g, '/')) || 'download';
  return join(downloadDir, safeName);
}

/**
 * The session a new tab opens in: its ephemeral context's, or the profile's
 * persistent one when it names no context. A context that no longer exists
 * (disposed while a popup was opening) yields nothing, never the persistent
 * session: an ephemeral session's pages must not land in the persistent profile.
 */
export function pickTabSession<S>(
  browserContextId: string | undefined,
  ephemeralSessions: ReadonlyMap<string, S>,
  persistentSession: () => S,
): S | undefined {
  if (!browserContextId) return persistentSession();
  return ephemeralSessions.get(browserContextId);
}

/** Electron's `DownloadItem` states, as its `updated` and `done` events report them. */
export type ElectronDownloadState = 'progressing' | 'interrupted' | 'completed' | 'cancelled';

/**
 * The CDP `Browser.downloadProgress` state of an Electron download: in
 * progress until `done`, then completed or canceled (an interrupted download
 * that ends is reported as canceled; CDP has no failed state).
 */
export function cdpDownloadState(
  state: ElectronDownloadState,
  done: boolean,
): 'inProgress' | 'completed' | 'canceled' {
  if (!done) return 'inProgress';
  return state === 'completed' ? 'completed' : 'canceled';
}
