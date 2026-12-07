import { metric } from '@/lib/telemetry';

/**
 * Publishes the frames that kept the main thread busy long enough to be felt
 * (jerky scroll, late clicks) as `ui.long_frame`, with where the time went.
 * Chromium only (`long-animation-frame`); elsewhere nothing is installed.
 */

/** A frame shorter than this is not reported. */
const MIN_FRAME_MS = 100;
/** A longer "frame" is a tab that slept (suspended, laptop lid), not a slow one. */
const MAX_FRAME_MS = 60_000;
/** At most this many frames per window, so a janky stretch cannot flood the sink. */
const MAX_FRAMES_PER_WINDOW = 30;
const WINDOW_MS = 10_000;
const MAX_TEXT = 80;

/** The fields read from a `PerformanceScriptTiming`. */
export interface LongFrameScript {
  duration: number;
  invoker?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
  forcedStyleAndLayoutDuration?: number;
}

/** The fields read from a `PerformanceLongAnimationFrameTiming`. */
export interface LongFrameEntry {
  startTime: number;
  duration: number;
  blockingDuration?: number;
  /** 0 when the frame did no rendering. */
  styleAndLayoutStart?: number;
  scripts?: readonly LongFrameScript[];
}

export interface LongFrameSummary {
  durationMs: number;
  attributes: Record<string, string>;
}

/** The file of a script URL, without its origin, folders or query. */
function fileOf(sourceURL: string | undefined): string {
  if (!sourceURL) return '';
  const path = sourceURL.split(/[?#]/)[0] ?? '';
  return path.slice(path.lastIndexOf('/') + 1).slice(0, MAX_TEXT);
}

/** The first segment of a path: the view the frame happened in. */
function viewOf(pathname: string): string {
  return pathname.split('/')[1] || 'threads';
}

/**
 * What a long frame spent its time on. `dominant` names the largest share:
 * scripts, the style and layout pass at the end of the frame, or neither
 * (`other`: the time is outside both, e.g. waiting for the frame to start).
 */
export function summarizeLongFrame(entry: LongFrameEntry, pathname: string): LongFrameSummary {
  const scripts = entry.scripts ?? [];
  let scriptMs = 0;
  let forcedLayoutMs = 0;
  let top: LongFrameScript | undefined;
  for (const script of scripts) {
    scriptMs += script.duration;
    forcedLayoutMs += script.forcedStyleAndLayoutDuration ?? 0;
    if (!top || script.duration > top.duration) top = script;
  }
  const styleLayoutMs = entry.styleAndLayoutStart
    ? Math.max(0, entry.startTime + entry.duration - entry.styleAndLayoutStart)
    : 0;
  const otherMs = Math.max(0, entry.duration - scriptMs - styleLayoutMs);
  const dominant =
    scriptMs >= styleLayoutMs && scriptMs >= otherMs
      ? 'script'
      : styleLayoutMs >= otherMs
        ? 'style-layout'
        : 'other';

  return {
    durationMs: Math.round(entry.duration),
    attributes: {
      dominant,
      view: viewOf(pathname),
      script_ms: String(Math.round(scriptMs)),
      style_layout_ms: String(Math.round(styleLayoutMs)),
      forced_layout_ms: String(Math.round(forcedLayoutMs)),
      blocking_ms: String(Math.round(entry.blockingDuration ?? 0)),
      invoker: (top?.invoker ?? '').slice(0, MAX_TEXT),
      fn: (top?.sourceFunctionName ?? '').slice(0, MAX_TEXT),
      src: fileOf(top?.sourceURL),
    },
  };
}

/**
 * Whether a frame kept the main thread from answering: long enough, and with
 * blocked time in it.
 *
 * A frame's duration also counts the wait until it is presented. A window that
 * is covered or in the background presents late with the main thread free
 * (`blockingDuration` 0): those were 7 of every 10 samples, about one a second
 * from an idle window, and none of them was a jerk.
 */
export function isFeltLongFrame(entry: LongFrameEntry): boolean {
  if (entry.duration < MIN_FRAME_MS || entry.duration >= MAX_FRAME_MS) return false;
  return (entry.blockingDuration ?? 0) > 0;
}

/** Lets `limit` calls through per `windowMs`; the rest are refused. */
export function createWindowLimiter(limit: number, windowMs: number, now: () => number) {
  let windowStart = now();
  let used = 0;
  return () => {
    const at = now();
    if (at - windowStart >= windowMs) {
      windowStart = at;
      used = 0;
    }
    if (used >= limit) return false;
    used++;
    return true;
  };
}

/** Starts reporting long frames; the returned function stops it. */
export function installLongFrameTelemetry(): () => void {
  if (
    typeof PerformanceObserver === 'undefined' ||
    !PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')
  ) {
    return () => {};
  }
  const allow = createWindowLimiter(MAX_FRAMES_PER_WINDOW, WINDOW_MS, () => performance.now());
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // The observer only receives `long-animation-frame` entries: the optional
      // fields of `LongFrameEntry` are theirs, which `PerformanceEntry` does not name.
      const frame: LongFrameEntry = entry;
      if (!isFeltLongFrame(frame) || !allow()) continue;
      const summary = summarizeLongFrame(frame, location.pathname);
      metric('ui.long_frame', summary.durationMs, {
        type: 'gauge',
        attributes: summary.attributes,
      });
    }
  });
  observer.observe({ type: 'long-animation-frame', buffered: false });
  return () => observer.disconnect();
}
