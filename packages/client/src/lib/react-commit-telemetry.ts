import { createWindowLimiter } from '@/lib/long-frame-telemetry';
import { metric } from '@/lib/telemetry';

/**
 * Names the React surface behind a long frame. `ui.long_frame` can only say
 * that React rendered (`react-dom`, `performWorkUntilDeadline`); a commit that
 * took long in one of the surfaces wrapped in `RenderProfiler` is published as
 * `ui.react_commit`, with the surface. React calls the profiler only in a
 * development build (or a profiling one): in production nothing is published.
 */

/** A commit shorter than this is not reported. */
const MIN_COMMIT_MS = 50;
/** At most this many commits per window, so a slow stretch cannot flood the sink. */
const MAX_COMMITS_PER_WINDOW = 30;
const WINDOW_MS = 10_000;

/** What React passes to a `<Profiler>`'s `onRender`, the fields read here. */
export interface ReactCommit {
  surface: string;
  phase: string;
  /** Time spent rendering the surface's subtree in this commit (memoized parts skipped). */
  actualDuration: number;
  /** Time a render of the whole subtree would take without any memoization. */
  baseDuration: number;
}

export interface ReactCommitSummary {
  durationMs: number;
  attributes: Record<string, string>;
}

/** The commit to publish, or null when it was short enough not to be felt. */
export function summarizeReactCommit(
  commit: ReactCommit,
  pathname: string,
): ReactCommitSummary | null {
  if (commit.actualDuration < MIN_COMMIT_MS) return null;
  return {
    durationMs: Math.round(commit.actualDuration),
    attributes: {
      surface: commit.surface,
      phase: commit.phase,
      view: pathname.split('/')[1] || 'threads',
      base_ms: String(Math.round(commit.baseDuration)),
    },
  };
}

const allow = createWindowLimiter(MAX_COMMITS_PER_WINDOW, WINDOW_MS, () => performance.now());

/** `onRender` of a `RenderProfiler`: publishes the commit when it was long. */
export function reportReactCommit(commit: ReactCommit): void {
  const summary = summarizeReactCommit(commit, location.pathname);
  if (!summary || !allow()) return;
  metric('ui.react_commit', summary.durationMs, {
    unit: 'ms',
    type: 'gauge',
    attributes: summary.attributes,
  });
}
