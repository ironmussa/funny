import type { ContextBreakdown, ContextBreakdownKind } from '@funny/shared';

/** Row id of the tokens the context gained after the snapshot was taken. */
export const ADDED_SINCE_UPDATE_ID = 'added_since_update';

export interface ContextRow {
  id?: string;
  name: string;
  tokens: number;
  kind: ContextBreakdownKind;
}

export interface ContextRows {
  /** In-window rows: content largest first, then the compaction buffer, then free space. */
  rows: ContextRow[];
  /** Out-of-window rows (deferred tool schemas), largest first. */
  deferred: ContextRow[];
  /** Tokens in the window, the snapshot's plus what was added since. */
  usedTokens: number;
  /** `usedTokens` as a whole percentage of the window. */
  percentage: number;
}

const byTokens = (a: ContextRow, b: ContextRow) => b.tokens - a.tokens;

/**
 * The rows of the context breakdown, as Claude's `/context` panel orders them.
 * `liveUsedTokens` is the context in use now (from the latest message); when it
 * is above the snapshot's total, the difference is an "Added since update" row
 * taken out of the free space, so the bar stays true between snapshots.
 */
export function contextRows(breakdown: ContextBreakdown, liveUsedTokens?: number): ContextRows {
  const present = breakdown.categories.filter((c) => c.tokens > 0);
  const content = present.filter((c) => c.kind === 'used');
  const buffer = present.filter((c) => c.kind === 'buffer');
  const free = present.filter((c) => c.kind === 'free');
  const deferred = present.filter((c) => c.kind === 'deferred').sort(byTokens);

  const freeTokens = free.reduce((n, c) => n + c.tokens, 0);
  const grown = (liveUsedTokens ?? 0) - breakdown.totalTokens;
  const added = Math.min(Math.max(0, grown), freeTokens);

  const used: ContextRow[] = [...content];
  if (added > 0) {
    used.push({
      id: ADDED_SINCE_UPDATE_ID,
      name: 'Added since update',
      tokens: added,
      kind: 'used',
    });
  }
  const left = freeTokens - added;
  const freeRows: ContextRow[] =
    added === 0 ? free : left > 0 ? [{ ...free[0], tokens: left }] : [];

  const usedTokens = breakdown.totalTokens + added;
  const percentage =
    breakdown.maxTokens > 0
      ? Math.round((usedTokens / breakdown.maxTokens) * 100)
      : breakdown.percentage;

  return {
    rows: [...used.sort(byTokens), ...buffer, ...freeRows],
    deferred,
    usedTokens,
    percentage,
  };
}
