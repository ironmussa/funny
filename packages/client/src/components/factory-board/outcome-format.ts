/**
 * How the outcome tables write their figures (openspec
 * factory-definition-and-measurement, factory-outcomes-over-time).
 */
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
