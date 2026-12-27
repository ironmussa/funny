/**
 * Receives JPEG frames from the runner and routes them to per-session canvas
 * renderers. Mirrors the pattern in `test-runner/BrowserPreview.tsx` but keyed
 * by `sessionId` so multiple panels can coexist (e.g. picture-in-picture in
 * the future).
 *
 * Frames arrive frequently (~30 fps). To minimize re-renders we keep the
 * latest frame in a module-level Map<sessionId, base64String> and emit a
 * single `'browser-session:frame'` CustomEvent so React components opt into
 * draws via `useSyncExternalStore` / `addEventListener` rather than receiving
 * an event prop on each tick.
 */

import {
  clearBrowserSessionDiagnostics,
  recordBrowserSessionFrame,
} from './browser-session-diagnostics';
import { markMemoryPhase } from './memory-phase';

/** Encoded JPEG frame payload: raw bytes from inline `browser.v1` frames or legacy base64. */
export type BrowserSessionFramePayload = Uint8Array | string;

const latestFrameBySession = new Map<string, BrowserSessionFramePayload>();

/** Called by the WS event dispatcher when a `browser-session:frame` arrives. */
export function ingestBrowserSessionFrame(
  sessionId: string,
  frame: BrowserSessionFramePayload,
): void {
  // The first frame is when the session starts costing memory. Marking here
  // rather than per frame keeps this a phase boundary, not a 30 fps event.
  if (!latestFrameBySession.has(sessionId)) markMemoryPhase('browser-session-open');

  recordBrowserSessionFrame(
    sessionId,
    frame instanceof Uint8Array ? frame.byteLength : frame.length,
  );
  latestFrameBySession.set(sessionId, frame);
  window.dispatchEvent(new CustomEvent('browser-session:frame', { detail: { sessionId } }));
}

export function getLatestFrame(sessionId: string): BrowserSessionFramePayload | null {
  return latestFrameBySession.get(sessionId) ?? null;
}

export function clearLatestFrame(sessionId: string): void {
  // Marked before the cleanup so the sample still reflects the session's cost.
  if (latestFrameBySession.has(sessionId)) markMemoryPhase('browser-session-close');

  latestFrameBySession.delete(sessionId);
  clearBrowserSessionDiagnostics(sessionId);
}

/**
 * Subscribe to frames for one session. Returns an unsubscribe function. Calls
 * `onFrame(frame)` whenever a new frame arrives for the given sessionId.
 */
export function subscribeToFrames(
  sessionId: string,
  onFrame: (frame: BrowserSessionFramePayload) => void,
): () => void {
  const listener = (e: Event) => {
    // SAFETY: 'browser-session:frame' is only dispatched by notifyFrame above, as a
    // CustomEvent whose detail is { sessionId }.
    const detail = (e as CustomEvent<{ sessionId: string }>).detail;
    if (detail.sessionId !== sessionId) return;
    const frame = latestFrameBySession.get(sessionId);
    if (frame) onFrame(frame);
  };
  window.addEventListener('browser-session:frame', listener);
  // Fire once with the current frame (if any) so late subscribers see the
  // last-known state immediately.
  const current = latestFrameBySession.get(sessionId);
  if (current) onFrame(current);
  return () => window.removeEventListener('browser-session:frame', listener);
}
