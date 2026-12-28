/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What Android says about an app's memory and frames (`dumpsys meminfo` and
 * `dumpsys gfxinfo`), and what those figures do not say about a game. Pure: the
 * commands run in `device-tools.ts`.
 */

export interface AppMemory {
  /** Proportional set size, in KB. */
  totalPssKb: number | null;
  /** Whether the app shows web pages, which draw on their own. */
  webView: boolean;
}

export interface AppFrames {
  rendered: number;
  /** Frames that missed their deadline. */
  janky: number;
  /** Time a frame took, in ms, by percentile. */
  percentilesMs: { p50: number | null; p90: number | null; p99: number | null };
}

const numberIn = (text: string, pattern: RegExp): number | null => {
  const found = pattern.exec(text);
  return found ? Number(found[1]) : null;
};

/** Null when the process is gone. */
export function parseMeminfo(output: string): AppMemory | null {
  if (/No process found/i.test(output) || !output.trim()) return null;
  return {
    totalPssKb: numberIn(output, /TOTAL PSS:\s+(\d+)/) ?? numberIn(output, /^\s*TOTAL\s+(\d+)/m),
    webView: (numberIn(output, /WebViews:\s+(\d+)/) ?? 0) > 0,
  };
}

/** An app with several processes has a section for each: the one that drew the most counts. */
export function parseGfxinfo(output: string): AppFrames | null {
  const sections = output.split(/^\*\* Graphics info for pid /m).slice(1);
  const frames = sections.flatMap((section): AppFrames[] => {
    const rendered = numberIn(section, /Total frames rendered:\s+(\d+)/);
    if (rendered === null) return [];
    const percentile = (p: number) =>
      rendered > 0 ? numberIn(section, new RegExp(`^${p}th percentile:\\s+(\\d+)ms`, 'm')) : null;
    return [
      {
        rendered,
        janky: numberIn(section, /Janky frames:\s+(\d+)/) ?? 0,
        percentilesMs: { p50: percentile(50), p90: percentile(90), p99: percentile(99) },
      },
    ];
  });
  return frames.reduce<AppFrames | null>(
    (most, one) => (most && most.rendered >= one.rendered ? most : one),
    null,
  );
}

const WEBVIEW_NOTICE =
  'This app shows a WebView. The frames are those of its window, not of the page: a game inside ' +
  'can draw far fewer. Use the frame rate the game itself reports.';
const OWN_SURFACE_NOTICE =
  'No frame was counted. Either nothing moved on the screen, or the app draws on its own surface ' +
  '(Unity, Unreal, video), which Android does not count here.';

export function performanceReport(input: {
  packageName: string;
  serial: string;
  memory: AppMemory;
  frames: AppFrames | null;
  sampledMs: number;
}): string {
  const { packageName, serial, memory, frames, sampledMs } = input;
  const seconds = sampledMs / 1000;
  const pss = memory.totalPssKb;
  const lines = [
    `Performance of ${packageName} on ${serial}`,
    `memory: ${pss === null ? 'not reported' : `${Math.round(pss / 1024)} MB (PSS)`}`,
  ];
  if (!frames) {
    lines.push('frames of its window: not reported');
  } else {
    const rate = Math.round(frames.rendered / seconds);
    lines.push(
      `frames of its window: ${frames.rendered} in ${seconds.toFixed(1)} s (${rate} per second), ${frames.janky} late`,
    );
    const { p50, p90, p99 } = frames.percentilesMs;
    if (p50 !== null) lines.push(`time per frame: p50 ${p50} ms, p90 ${p90} ms, p99 ${p99} ms`);
  }
  if (memory.webView) lines.push(WEBVIEW_NOTICE);
  else if (frames?.rendered === 0) lines.push(OWN_SURFACE_NOTICE);
  return lines.join('\n');
}
