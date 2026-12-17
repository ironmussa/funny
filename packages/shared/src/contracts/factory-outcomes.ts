/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: contract
 * @domain layer: shared
 *
 * Outcome breakdown of a factory's runs over a rolling window (openspec
 * factory-definition-and-measurement, D1): figures grouped by flow step,
 * provider, model and flow version (`flowCommit` for repository flows,
 * `flowBuildVersion` for built-in flows).
 */

import { z } from 'zod';

import type { FactoryScorerSummary } from './factory-scorers.js';
import type { FactoryFlowSource } from './factory.js';

export const FACTORY_OUTCOMES_WINDOWS = [7, 30, 90] as const;

export const factoryOutcomesWindowSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);

export type FactoryOutcomesWindow = z.infer<typeof factoryOutcomesWindowSchema>;

export const factoryOutcomesInputSchema = z.object({
  projectId: z.string().min(1),
  windowDays: factoryOutcomesWindowSchema.default(30),
});

export type FactoryOutcomesInput = z.infer<typeof factoryOutcomesInputSchema>;

/** One row of the outcome breakdown: a (step, provider, model, flow version) group. */
export interface FactoryOutcomeGroup {
  /** Flow step name (`implement`, `address`, `review`, `triage`, ...). */
  step: string;
  /** Provider name, or null when unrecorded (runs from before role agents were stored). */
  provider: string | null;
  /** Model name, or null when unrecorded. */
  model: string | null;
  /** Where the flow came from (`repository`, `built-in`), or null on older runs. */
  flowSource: FactoryFlowSource | null;
  /**
   * Flow version key: `flowCommit` for repository flows, `flowBuildVersion`
   * for built-in flows, or null on older runs without either.
   */
  flowVersion: string | null;
  /** Distinct runs in the window that executed this step in this group. */
  runs: number;
  /** Runs in this group whose first review passed; null for non-implementing steps. */
  firstReviewPassed: number | null;
  /** Runs in this group that had at least one review (0 for non-implementing steps). */
  firstReviewTotal: number;
  /** Share of reviewed runs whose first review passed; null when none reviewed or non-implementing. */
  firstReviewPassRate: number | null;
  /** Mean `metrics.agentFixes` across runs in this group; null for non-implementing steps. */
  meanAgentFixes: number | null;
  /** Total CI rounds that ended red (`metrics.ciRed`); null for non-implementing steps. */
  ciRedRounds: number | null;
  /** Runs in this group that ended `merged`; null for non-implementing steps. */
  mergedRuns: number | null;
  /** Median completed execution duration of this step in milliseconds, or null when none recorded. */
  medianStepDurationMs: number | null;
  /** Median admission-to-merge time in milliseconds; null when none merged or non-implementing. */
  medianTimeToMergeMs: number | null;
  /** Verdict counts for role steps (`review`, `triage`); null for other steps. */
  verdicts: Record<string, number> | null;
  /**
   * Cost in USD (openspec factory-outcomes-over-time, D1/D2). For an
   * implementing group: the summed cost of its runs with a recorded cost; for
   * a role group: the summed cost of that role's threads. Null when none has
   * a cost. Absent from older servers.
   */
  costTotalUsd?: number | null;
  /** Mean cost per run with a cost (implementing) or per role thread with a cost (role). */
  costMeanUsd?: number | null;
  /**
   * Implementing groups only: the total cost of the runs with a cost, merged or
   * not, divided by those of them that merged; null when none merged.
   */
  costPerMergedRunUsd?: number | null;
  /** Runs (implementing) or role threads (role) with a recorded cost. */
  withCost?: number;
  /**
   * Waits for a person (implementing groups, openspec
   * factory-outcomes-over-time, D4), over the runs with a gate outcome
   * record (`personWaitRuns`): the mean number of holds a person resolved or
   * left open, the median time those a person resolved lasted, and the merged
   * runs no person acted on. Null when no run of the group has a record.
   */
  meanPersonWaits?: number | null;
  medianPersonWaitMs?: number | null;
  mergedWithoutPerson?: number | null;
  personWaitRuns?: number;
  /** Per-scorer pass counts over scored runs in this group (openspec factory-definition-and-measurement, D5). */
  scores?: FactoryScorerSummary[];
}

export interface FactoryOutcomesResponse {
  windowDays: FactoryOutcomesWindow;
  /** Total runs of the factory in the window (regardless of grouping). */
  totalRuns: number;
  groups: FactoryOutcomeGroup[];
}
