/**
 * How big, how sharp and how often the panel's screencast frames are.
 *
 * The page viewport (desktop 1920×1080, or a phone / tablet preset) is what the
 * page lays out against; the frame is only a picture of it. Sending the frame at
 * the viewport's size when the panel shows it at half that wasted about 3/4 of
 * the pixels. `auto` sizes the frame to the panel on screen instead. Clicks are
 * unaffected: the panel maps them through the viewport size, not the frame's.
 */
import type { StreamQuality, WSBrowserSessionInputData } from '@funny/shared';
import { parseStreamQuality } from '@funny/shared/stream-quality';

import { log } from '../../lib/logger.js';
import { BROWSER_STREAM_PROFILES } from '../stream-profiles.js';
import type { BrowserSession } from './session-record.js';

/** The browser session log namespace (NS in session-record.ts, which imports this module). */
const NS = 'browser-session';

export interface StreamSettings {
  quality: StreamQuality;
  /** The panel's canvas size on screen in device pixels; null until it reports one. */
  display: { width: number; height: number } | null;
}

export interface ScreencastPlan {
  maxWidth: number;
  maxHeight: number;
  /** JPEG quality, 0–100. */
  quality: number;
  everyNthFrame: number;
  /** Maximum frames per second acknowledged to Chrome's screencast. */
  maxFps: number;
}

export const DEFAULT_STREAM_SETTINGS: StreamSettings = { quality: 'auto', display: null };

/**
 * Frame widths are rounded up to this step, so resizing the panel restarts the
 * screencast (which CDP needs to change its size) only every so many pixels.
 */
const WIDTH_STEP = 160;
const MIN_WIDTH = 320;
const MAX_DISPLAY = 16_384;

/** The screencast for these settings, the session's viewport and whether it records. */
export function planScreencast(
  settings: StreamSettings,
  viewport: { width: number; height: number },
  recording: boolean,
): ScreencastPlan {
  // A recording keeps one sharp frame size from start to end, whatever the panel shows.
  const profile = BROWSER_STREAM_PROFILES[recording ? 'high' : settings.quality];
  const full = {
    maxWidth: viewport.width,
    maxHeight: viewport.height,
    quality: profile.jpegQuality,
    everyNthFrame: 1,
    maxFps: profile.maxFps,
  };
  if (profile.size === 'viewport' || !settings.display) return full;

  const fit = Math.min(
    1,
    settings.display.width / viewport.width,
    settings.display.height / viewport.height,
  );
  const scale = profile.size === 'half-panel' ? fit / 2 : fit;
  const width = Math.min(
    viewport.width,
    Math.max(MIN_WIDTH, Math.ceil((viewport.width * scale) / WIDTH_STEP) * WIDTH_STEP),
  );
  return {
    maxWidth: width,
    // The same aspect as the viewport: CDP fits the frame inside both bounds.
    maxHeight: Math.ceil((viewport.height * width) / viewport.width),
    quality: profile.jpegQuality,
    everyNthFrame: profile.everyNthFrame,
    maxFps: profile.maxFps,
  };
}

function samePlan(a: ScreencastPlan | null, b: ScreencastPlan): boolean {
  return (
    !!a &&
    a.maxWidth === b.maxWidth &&
    a.maxHeight === b.maxHeight &&
    a.quality === b.quality &&
    a.everyNthFrame === b.everyNthFrame &&
    a.maxFps === b.maxFps
  );
}

function displaySize(n: number | undefined): n is number {
  return n !== undefined && Number.isInteger(n) && n > 0 && n <= MAX_DISPLAY;
}

/** The settings a panel `stream` input asks for, or null when it is not valid. */
export function panelStreamSettings(
  input: Pick<WSBrowserSessionInputData, 'streamQuality' | 'displayWidth' | 'displayHeight'>,
): StreamSettings | null {
  const { displayWidth, displayHeight } = input;
  const quality = parseStreamQuality(input.streamQuality);
  if (!quality) return null;
  if (displayWidth === undefined && displayHeight === undefined) {
    return { quality, display: null };
  }
  if (!displaySize(displayWidth) || !displaySize(displayHeight)) return null;
  return { quality, display: { width: displayWidth, height: displayHeight } };
}

/** The screencast a new CDP client for the session starts with (a popup switch re-attaches). */
export function startingScreencast(s: BrowserSession): ScreencastPlan {
  s.screencastPlan = planScreencast(s.stream, s.viewport, !!s.recorder);
  return s.screencastPlan;
}

/**
 * Restart the session's screencast when the panel's quality, its size on
 * screen, the viewport or a recording changed what it should send.
 * `recording` lets a recording switch to its sharp frames before it starts.
 * A failure keeps the previous frames flowing and is only logged.
 */
export async function applyScreencast(s: BrowserSession, recording = !!s.recorder): Promise<void> {
  const plan = planScreencast(s.stream, s.viewport, recording);
  if (!s.chromeSession || samePlan(s.screencastPlan, plan)) return;
  const result = await s.chromeSession.setScreencast(plan);
  if (result.isErr()) {
    log.warn('Could not change the screencast', {
      namespace: NS,
      sessionId: s.sessionId,
      error: result.error.message,
    });
    return;
  }
  s.screencastPlan = plan;
}

/** A panel `stream` input: keep its settings and re-plan the screencast. */
export async function applyPanelStream(
  s: BrowserSession,
  input: Pick<WSBrowserSessionInputData, 'streamQuality' | 'displayWidth' | 'displayHeight'>,
): Promise<void> {
  const stream = panelStreamSettings(input);
  if (!stream) {
    log.warn('Invalid panel stream settings', { namespace: NS, sessionId: s.sessionId });
    return;
  }
  s.stream = stream;
  await applyScreencast(s);
}
