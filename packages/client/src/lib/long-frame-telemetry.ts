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

/** The frame's scripts added up: their time, the forced layout, the longest one and the one that forced the most. */
function tallyScripts(scripts: readonly LongFrameScript[]) {
  let scriptMs = 0;
  let forcedLayoutMs = 0;
  let top: LongFrameScript | undefined;
  // The script that forced the most style and layout: often not the longest one.
  let forcer: LongFrameScript | undefined;
  let forcerMs = 0;
  for (const script of scripts) {
    scriptMs += script.duration;
    const forced = script.forcedStyleAndLayoutDuration ?? 0;
    forcedLayoutMs += forced;
    if (!top || script.duration > top.duration) top = script;
    if (forced > forcerMs) {
      forcer = script;
      forcerMs = forced;
    }
  }
  return { scriptMs, forcedLayoutMs, top, forcer };
}

/** Where a script came from; empty values when there is none. */
function scriptOrigin(script: LongFrameScript | undefined) {
  return {
    invoker: (script?.invoker ?? '').slice(0, MAX_TEXT),
    fn: (script?.sourceFunctionName ?? '').slice(0, MAX_TEXT),
    src: fileOf(script?.sourceURL),
  };
}

/** The largest share of a frame: its scripts, its style and layout pass, or neither. */
function dominantShare(scriptMs: number, styleLayoutMs: number, otherMs: number): string {
  if (scriptMs >= styleLayoutMs && scriptMs >= otherMs) return 'script';
  return styleLayoutMs >= otherMs ? 'style-layout' : 'other';
}

/**
 * What a long frame spent its time on. `dominant` names the largest share:
 * scripts, the style and layout pass at the end of the frame, or neither
 * (`other`: the time is outside both, e.g. waiting for the frame to start).
 */
export function summarizeLongFrame(
  entry: LongFrameEntry,
  pathname: string,
  target = '',
): LongFrameSummary {
  const { scriptMs, forcedLayoutMs, top, forcer } = tallyScripts(entry.scripts ?? []);
  const styleLayoutMs = entry.styleAndLayoutStart
    ? Math.max(0, entry.startTime + entry.duration - entry.styleAndLayoutStart)
    : 0;
  const otherMs = Math.max(0, entry.duration - scriptMs - styleLayoutMs);
  const longest = scriptOrigin(top);
  const forcing = scriptOrigin(forcer);

  return {
    durationMs: Math.round(entry.duration),
    attributes: {
      dominant: dominantShare(scriptMs, styleLayoutMs, otherMs),
      view: viewOf(pathname),
      script_ms: String(Math.round(scriptMs)),
      style_layout_ms: String(Math.round(styleLayoutMs)),
      forced_layout_ms: String(Math.round(forcedLayoutMs)),
      blocking_ms: String(Math.round(entry.blockingDuration ?? 0)),
      invoker: longest.invoker,
      fn: longest.fn,
      src: longest.src,
      forced_invoker: forcing.invoker,
      forced_fn: forcing.fn,
      forced_src: forcing.src,
      // What the user pressed, when the frame handled an input; empty otherwise.
      target,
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

/** A user input and the element it was aimed at. */
export interface InputMark {
  /** `event.timeStamp`: on the same clock as a frame's `startTime`. */
  at: number;
  target: string;
}

/**
 * The nearest `data-testid` of an input's target, else its tag: what the user
 * pressed. A long frame only names its script (`DIV.onclick`), never the element.
 */
function inputTargetOf(element: Element | null): string {
  const named = element?.closest('[data-testid]')?.getAttribute('data-testid');
  return (named || element?.tagName.toLowerCase() || '').slice(0, MAX_TEXT);
}

/** An input is stamped when it happens, a little before the frame that handles it starts. */
const INPUT_LEAD_MS = 100;

/** The input the frame handled, if any: one made just before or during it. */
export function inputOfFrame(entry: LongFrameEntry, last: InputMark | null): string {
  if (!last) return '';
  const inFrame =
    last.at >= entry.startTime - INPUT_LEAD_MS && last.at <= entry.startTime + entry.duration;
  return inFrame ? last.target : '';
}

const INPUT_EVENTS = ['click', 'keydown'] as const;

/** Starts reporting long frames; the returned function stops it. */
export function installLongFrameTelemetry(): () => void {
  if (
    typeof PerformanceObserver === 'undefined' ||
    !PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')
  ) {
    return () => {};
  }
  const allow = createWindowLimiter(MAX_FRAMES_PER_WINDOW, WINDOW_MS, () => performance.now());
  let lastInput: InputMark | null = null;
  const markInput = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    lastInput = { at: event.timeStamp, target: inputTargetOf(target) };
  };
  for (const type of INPUT_EVENTS) {
    document.addEventListener(type, markInput, { capture: true, passive: true });
  }
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // The observer only receives `long-animation-frame` entries: the optional
      // fields of `LongFrameEntry` are theirs, which `PerformanceEntry` does not name.
      const frame: LongFrameEntry = entry;
      if (!isFeltLongFrame(frame) || !allow()) continue;
      const summary = summarizeLongFrame(frame, location.pathname, inputOfFrame(frame, lastInput));
      metric('ui.long_frame', summary.durationMs, {
        unit: 'ms',
        type: 'gauge',
        attributes: summary.attributes,
      });
    }
  });
  observer.observe({ type: 'long-animation-frame', buffered: false });
  return () => {
    observer.disconnect();
    for (const type of INPUT_EVENTS) document.removeEventListener(type, markInput, true);
  };
}
