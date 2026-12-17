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

import {
  factoryOutcomePeriodSchema,
  MAX_OUTCOME_PERIODS,
  type FactoryOutcomePeriod,
} from './factory-outcome-periods.js';
import type { FactoryScorerSummary } from './factory-scorers.js';
import type { FactoryFlowSource } from './factory.js';

export const FACTORY_OUTCOMES_WINDOWS = [7, 30, 90] as const;

export const factoryOutcomesWindowSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);

export type FactoryOutcomesWindow = z.infer<typeof factoryOutcomesWindowSchema>;

/** An ISO date (`2026-12-07`) or date-time naming any instant inside the period. */
const periodStartSchema = z.string().refine((value) => Number.isFinite(Date.parse(value)), {
  message: 'start must be an ISO date',
});

/**
 * The breakdown over a rolling window (`windowDays`, 30 by default) or over
 * one calendar period (`period` and `start`, openspec
 * factory-outcomes-over-time); never both.
 */
export const factoryOutcomesInputSchema = z
  .object({
    projectId: z.string().min(1),
    windowDays: factoryOutcomesWindowSchema.optional(),
    period: factoryOutcomePeriodSchema.optional(),
    start: periodStartSchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.windowDays !== undefined && (input.period || input.start)) {
      ctx.addIssue({ code: 'custom', message: 'Ask for a window or a period, not both' });
    }
    if ((input.period === undefined) !== (input.start === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'A period needs its start, and a start its period' });
    }
  });

export type FactoryOutcomesInput = z.input<typeof factoryOutcomesInputSchema>;

/** What the breakdown covers: a rolling window, or one calendar period. */
export type FactoryOutcomesSelection =
  | { windowDays: FactoryOutcomesWindow }
  | { period: FactoryOutcomePeriod; start: string };

/** The selection an input names (a window of 30 days when it names none). */
export function outcomesSelectionOf(input: {
  windowDays?: FactoryOutcomesWindow;
  period?: FactoryOutcomePeriod;
  start?: string;
}): FactoryOutcomesSelection {
  if (input.period && input.start) return { period: input.period, start: input.start };
  return { windowDays: input.windowDays ?? 30 };
}

export const factoryOutcomeSeriesInputSchema = z
  .object({
    projectId: z.string().min(1),
    period: factoryOutcomePeriodSchema,
    count: z.number().int().min(1),
  })
  .superRefine((input, ctx) => {
    if (input.count > MAX_OUTCOME_PERIODS[input.period]) {
      ctx.addIssue({
        code: 'custom',
        message: `At most ${MAX_OUTCOME_PERIODS[input.period]} periods of a ${input.period}`,
      });
    }
  });

export type FactoryOutcomeSeriesInput = z.infer<typeof factoryOutcomeSeriesInputSchema>;

/** Where a merged run's watch is (openspec factory-outcomes-over-time, D5). */
export const FACTORY_MERGE_STATES = ['watching', 'held', 'regressed'] as const;
export type FactoryMergeState = (typeof FACTORY_MERGE_STATES)[number];

/** What marked a merge that did not hold, in the order a check records them. */
export const FACTORY_MERGE_SIGNALS = ['reverted', 'reopened', 'follow_up'] as const;
export type FactoryMergeSignal = (typeof FACTORY_MERGE_SIGNALS)[number];

/** A merged run's durability result, as a reader sees it. No gate reads it. */
export interface FactoryMergeCheck {
  state: FactoryMergeState;
  mergedAt: string;
  watchUntil: string;
  /** The signal of a `regressed` result, its reference (a commit, or an issue number) and when. */
  signal: FactoryMergeSignal | null;
  signalRef: string | null;
  signalAt: string | null;
}

/**
 * How the watched merges of a group or a period turned out. Runs never
 * watched (merged before the watch existed) are not counted. `heldShare` is
 * over the watches that ended (`held` + regressed), null while none has.
 */
export interface FactoryDurabilityFigures {
  watching: number;
  held: number;
  reverted: number;
  reopened: number;
  followUp: number;
  heldShare: number | null;
}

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
  /** Merge durability of the group's merged runs (implementing groups); absent without a watched merge. */
  durability?: FactoryDurabilityFigures;
  /** Per-scorer pass counts over scored runs in this group (openspec factory-definition-and-measurement, D5). */
  scores?: FactoryScorerSummary[];
}

/** The cost and person-wait figures a group and a period share (always present on a period). */
type SharedMeasure =
  | 'costTotalUsd'
  | 'costMeanUsd'
  | 'costPerMergedRunUsd'
  | 'withCost'
  | 'meanPersonWaits'
  | 'medianPersonWaitMs'
  | 'mergedWithoutPerson'
  | 'personWaitRuns';

/** The run-level figures of a set of runs: one period of a series. */
export interface FactoryOutcomeFigures
  extends
    Required<Pick<FactoryOutcomeGroup, SharedMeasure>>,
    Pick<FactoryOutcomeGroup, 'durability' | 'scores'> {
  runs: number;
  mergedRuns: number;
  firstReviewPassed: number;
  firstReviewTotal: number;
  firstReviewPassRate: number | null;
  meanAgentFixes: number | null;
  ciRedRounds: number;
  medianTimeToMergeMs: number | null;
}

/** One calendar period of a series (openspec factory-outcomes-over-time, D3). */
export interface FactoryOutcomePeriodRow {
  /** Inclusive start and exclusive end, ISO date-times in UTC. */
  start: string;
  end: string;
  /** No run started in it: `figures` is null, never zeros. */
  empty: boolean;
  /**
   * Its figures can still change: it is the current period, one of its runs
   * has not ended, or one of its merges is still watched.
   */
  open: boolean;
  figures: FactoryOutcomeFigures | null;
  /** The flow versions and the implementing models (`provider/model`) that ran in it. */
  flowVersions: string[];
  models: string[];
}

export interface FactoryOutcomeSeriesResponse {
  period: FactoryOutcomePeriod;
  /** Oldest first, ending with the current period. */
  periods: FactoryOutcomePeriodRow[];
}

export interface FactoryOutcomesResponse {
  /** The rolling window it covers; null when it covers one calendar period (`range`). */
  windowDays: FactoryOutcomesWindow | null;
  /** The calendar period it covers, when asked for one. */
  range?: { period: FactoryOutcomePeriod; start: string; end: string };
  /** Total runs of the factory in the window (regardless of grouping). */
  totalRuns: number;
  groups: FactoryOutcomeGroup[];
}
