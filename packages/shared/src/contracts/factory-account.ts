/**
 * What the usage of a member's provider account does to their issue factories:
 * the limit it reached (openspec factory-account-limit-pause), and the 5-hour
 * usage at which a factory starts nothing new, before that (issue #799).
 */
import { z } from 'zod';

/** The threshold of `usageHoldPercent` unless a member sets another, and its limits. */
export const DEFAULT_USAGE_HOLD_PERCENT = 90;
export const USAGE_HOLD_PERCENT_RANGE = { min: 1, max: 100 } as const;

export const usageHoldPercentSchema = z
  .number()
  .int()
  .min(USAGE_HOLD_PERCENT_RANGE.min)
  .max(USAGE_HOLD_PERCENT_RANGE.max);

/**
 * How a `blockedReason` that names the usage hold starts, so a client tells it
 * from a problem the member must fix (`isUsageHoldReason`).
 */
export const USAGE_HOLD_REASON = "The account's 5-hour usage";

/** Whether a factory's `blockedReason` is the usage hold, which ends by itself. */
export const isUsageHoldReason = (reason: string | null): boolean =>
  reason?.startsWith(USAGE_HOLD_REASON) ?? false;

/** The member's 5-hour account usage at the factory's threshold: nothing new is admitted. */
export interface FactoryUsageHold {
  /** Percent of the window used, as last read. */
  utilization: number;
  /** The factory's threshold it reached. */
  threshold: number;
  /** When the window resets (ISO 8601), or null when unknown. */
  resetsAt: string | null;
}

/** An open account-limit pause, as a member sees it. */
export interface FactoryAccountLimitPause {
  /** `probing`: one waiting run is checking whether the limit lifted. */
  state: 'paused' | 'probing';
  /** When the provider said the limit resets (ISO 8601), or null when unknown. */
  resetsAt: string | null;
  /** The provider's limit window (`five_hour`, `seven_day`, …), when known. */
  window: string | null;
  openedAt: string;
}

/** What a member's account holds of their factory, as its settings say it. */
export interface FactoryAccountHolds {
  /**
   * The member's provider account usage limit that pauses their factories
   * (openspec factory-account-limit-pause), or null. Absent on answers that
   * do not look it up.
   */
  accountLimit?: FactoryAccountLimitPause | null;
  /**
   * The 5-hour usage that keeps the factory from admitting new runs (issue
   * #799), or null; null too while `accountLimit` is set, which says more.
   * Absent on answers that do not look it up.
   */
  usageHold?: FactoryUsageHold | null;
}
