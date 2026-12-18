/**
 * How the outcome tables write their figures (openspec
 * factory-definition-and-measurement, factory-outcomes-over-time).
 */
import type { FactoryDurabilityFigures } from '@funny/shared/contracts/factory-outcomes';
import type { FactoryScorerSummary } from '@funny/shared/contracts/factory-scorers';

import { formatActionDuration } from '@/lib/github-actions';

export const DASH = '—';
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

/** A flow version: a commit shortened to 7 characters, a build version as it is. */
export function formatVersion(version: string | null): string {
  if (!version) return DASH;
  return FULL_SHA_RE.test(version) ? version.slice(0, 7) : version;
}

/** A cost in USD, or a dash when none is recorded. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return DASH;
  return `$${value < 10 ? value.toFixed(2) : value.toFixed(1)}`;
}

export function formatDurationOrDash(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? DASH : formatActionDuration(ms);
}

/** A share with its count beside it: `75% (9/12)`, or a dash with nothing to share. */
export function formatShare(part: number, whole: number): string {
  if (whole === 0) return DASH;
  return `${Math.round((part / whole) * 100)}% (${part}/${whole})`;
}

/**
 * How watched merges turned out: `6/8 held · 1 reopened · 1 follow-up · 2 watching`
 * (openspec factory-outcomes-over-time). A dash when none was watched.
 */
export function formatDurability(durability: FactoryDurabilityFigures | undefined): string {
  if (!durability) return DASH;
  const ended = durability.held + durability.reverted + durability.reopened + durability.followUp;
  const parts = [ended > 0 ? `${durability.held}/${ended} held` : 'none ended'];
  if (durability.reverted) parts.push(`${durability.reverted} reverted`);
  if (durability.reopened) parts.push(`${durability.reopened} reopened`);
  if (durability.followUp) parts.push(`${durability.followUp} follow-up`);
  if (durability.watching) parts.push(`${durability.watching} watching`);
  return parts.join(' · ');
}

/**
 * A scorer's passing runs: `8/10` over merged runs, and the runs that did not
 * merge apart (`· not merged 1/4`), never added together.
 */
export function formatScorer(summary: FactoryScorerSummary | undefined): string {
  if (!summary) return DASH;
  const merged = summary.scored > 0 ? `${summary.passed}/${summary.scored}` : DASH;
  if (!summary.notMerged) return merged;
  return `${merged} · not merged ${summary.notMerged.passed}/${summary.notMerged.scored}`;
}
