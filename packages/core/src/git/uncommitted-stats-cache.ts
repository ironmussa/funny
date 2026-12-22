/**
 * The last known uncommitted stats of each checkout, for the commit graph's
 * branch chips. Apart from `branch-uncommitted-stats.ts` so that
 * `invalidateStatusCache` can drop them without an import cycle.
 */

import type { DomainError } from '@funny/shared/errors';
import { createStaleWhileRevalidate } from '@funny/shared/stale-while-revalidate';

/** What a checkout has not committed yet. */
export interface UncommittedStats {
  /** Tracked dirty files plus untracked files, as the graph's WIP row counts them. */
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/** Keyed by the checkout's path, like the diff summaries (`diff.ts`). */
export const uncommittedStatsCache = createStaleWhileRevalidate<UncommittedStats, DomainError>({
  freshMs: 1_000,
  maxStaleMs: 5 * 60_000,
  capacity: 500,
  refreshConcurrency: 2,
});

/** Drop the cached stats of a checkout, or all of them. */
export function invalidateUncommittedStats(cwd?: string): void {
  if (cwd) uncommittedStatsCache.invalidateWhere((key) => key === cwd);
  else uncommittedStatsCache.clear();
}
