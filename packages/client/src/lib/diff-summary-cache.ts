import type { DiffSummaryResponse } from '@funny/shared';

/**
 * The last diff summaries the review pane loaded, per git context, so a quick
 * switch back to a thread (the grid's selection moving between columns) shows
 * its summary without asking the runner for it again. An entry is reused only
 * while the context's git status is the one it was loaded with and for at most
 * `DIFF_SUMMARY_REUSE_MS`; anything else asks again.
 */

/** How long a loaded summary may stand in for a new request. */
export const DIFF_SUMMARY_REUSE_MS = 15_000;

/** Contexts kept; the least recently used one is dropped beyond it. */
export const DIFF_SUMMARY_CACHE_LIMIT = 4;

interface Entry {
  summary: DiffSummaryResponse;
  snapshot: string;
  at: number;
}

export interface DiffSummaryCache {
  /** Remember the summary loaded for `context` while its status was `snapshot`. */
  put(context: string, snapshot: string | null, summary: DiffSummaryResponse): void;
  /** The summary to reuse for `context` at `snapshot`, or null when it must be loaded. */
  take(context: string, snapshot: string | null): DiffSummaryResponse | null;
}

/**
 * The git status a summary was loaded against. Null while the status is not
 * known, which never matches: without it nothing tells the summary is current.
 */
export function gitStatusSnapshot(
  branch: string | undefined,
  dirtyFileCount: number | undefined,
  linesAdded: number | undefined,
  linesDeleted: number | undefined,
): string | null {
  if (dirtyFileCount === undefined) return null;
  return [branch ?? '', dirtyFileCount, linesAdded ?? 0, linesDeleted ?? 0].join(':');
}

export function createDiffSummaryCache(now: () => number = Date.now): DiffSummaryCache {
  const entries = new Map<string, Entry>();
  return {
    put(context, snapshot, summary) {
      entries.delete(context);
      if (snapshot === null) return;
      entries.set(context, { summary, snapshot, at: now() });
      if (entries.size > DIFF_SUMMARY_CACHE_LIMIT) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
    take(context, snapshot) {
      const entry = entries.get(context);
      if (!entry) return null;
      if (
        snapshot === null ||
        entry.snapshot !== snapshot ||
        now() - entry.at > DIFF_SUMMARY_REUSE_MS
      ) {
        entries.delete(context);
        return null;
      }
      return entry.summary;
    },
  };
}
