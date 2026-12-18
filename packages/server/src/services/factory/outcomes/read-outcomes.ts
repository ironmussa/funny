/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Reads a factory's runs, step timings, scores, costs and gate records over a
 * rolling window or a range of calendar periods, and computes its outcome
 * breakdown (openspec factory-definition-and-measurement, D1) or its series
 * per period (openspec factory-outcomes-over-time, D3).
 */

import type { FactoryStepTiming } from '@funny/shared/contracts/factory';
import {
  lastPeriods,
  MAX_OUTCOME_PERIODS,
  periodRangeOf,
  type FactoryOutcomePeriod,
} from '@funny/shared/contracts/factory-outcome-periods';
import type {
  FactoryOutcomeSeriesResponse,
  FactoryOutcomesResponse,
  FactoryOutcomesSelection,
  FactoryOutcomesWindow,
} from '@funny/shared/contracts/factory-outcomes';
import type { FactoryScoreRecord } from '@funny/shared/contracts/factory-scorers';
import { internal, type DomainError } from '@funny/shared/errors';
import { and, eq, gte, lt } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
import { createMergeChecksStore } from '../durability/index.js';
import {
  liveRunCost,
  readGateOutcomesForRuns,
  stepTimingsFor,
  TERMINAL_STATES,
  threadCostsOf,
  threadsOf,
  toView,
  type FactoryRunView,
} from '../runs/index.js';
import { createFactoryScoresRepository } from '../scorers/index.js';
import { summarizeOutcomes, type OutcomeExtras, type OutcomeRange } from './summarize-outcomes.js';
import { summarizeSeries } from './summarize-series.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const dbError = (message: string) => (cause: unknown) =>
  internal(`${message}: ${cause instanceof Error ? cause.message : String(cause)}`);

/** Everything the breakdown and the series read besides the runs. */
interface RunFacts {
  timingsByRun: Map<string, FactoryStepTiming[]>;
  scoresByRun: Map<string, FactoryScoreRecord[]>;
  extras: OutcomeExtras;
}

/** A factory's runs that started in `[from, to)`. */
function runsStartedIn(
  factoryId: string,
  from: number,
  to: number,
): ResultAsync<FactoryRunView[], DomainError> {
  return ResultAsync.fromPromise(
    db
      .select()
      .from(factoryRuns)
      .where(
        and(
          eq(factoryRuns.factoryId, factoryId),
          gte(factoryRuns.startedAt, new Date(from).toISOString()),
          lt(factoryRuns.startedAt, new Date(to).toISOString()),
        ),
      ),
    dbError('Failed to read factory runs for outcomes'),
  ).map((rows) => rows.map(toView));
}

function factsOf(runs: readonly FactoryRunView[]): ResultAsync<RunFacts, DomainError> {
  if (runs.length === 0) {
    return okAsync({ timingsByRun: new Map(), scoresByRun: new Map(), extras: {} });
  }
  const runIds = runs.map((run) => run.id);
  return ResultAsync.combine([
    stepTimingsFor(runIds, dbError('Failed to read step timings for outcomes')),
    createFactoryScoresRepository()
      .listForRuns(runIds)
      .mapErr((e) => internal(`Failed to read factory scores for outcomes: ${e.message}`)),
    costExtrasOf(runs),
    readGateOutcomesForRuns(runIds).mapErr((e) =>
      internal(`Failed to read gate outcomes for outcomes: ${e.message}`),
    ),
    createMergeChecksStore()
      .forRuns(runIds)
      .mapErr((e) => internal(`Failed to read merge checks for outcomes: ${e.message}`)),
  ]).map(([timingsByRun, scoresByRun, extras, gateRecords, mergeChecks]) => ({
    timingsByRun,
    scoresByRun,
    extras: {
      ...extras,
      gateRecords,
      mergeChecks,
      watchingRunIds: new Set(
        [...mergeChecks.values()].flatMap((c) => (c.state === 'watching' ? [c.runId] : [])),
      ),
    },
  }));
}

/**
 * Compute the outcome breakdown for one factory over the last `windowDays`
 * days or over one calendar period. Reads every run of the factory that
 * started in it directly from storage, independent of run-list filters or
 * pagination.
 */
export function readFactoryOutcomes(
  factoryId: string,
  selection: FactoryOutcomesSelection,
  now: number = Date.now(),
): ResultAsync<FactoryOutcomesResponse, DomainError> {
  const bounds = boundsOf(selection, now);
  return runsStartedIn(factoryId, bounds.from, bounds.to).andThen((runs) =>
    factsOf(runs).map(({ timingsByRun, scoresByRun, extras }) =>
      summarizeOutcomes(runs, timingsByRun, bounds.summary, now, scoresByRun, extras),
    ),
  );
}

/** The start times a selection reads, and what `summarizeOutcomes` filters by. */
interface SelectionBounds {
  from: number;
  to: number;
  summary: FactoryOutcomesWindow | OutcomeRange;
}

function boundsOf(selection: FactoryOutcomesSelection, now: number): SelectionBounds {
  if ('period' in selection) {
    const range = periodRangeOf(selection.period, Date.parse(selection.start));
    return { ...range, summary: { period: selection.period, ...range } };
  }
  // A window ends now; the upper bound only keeps a clock skew from dropping a run.
  return {
    from: now - selection.windowDays * DAY_MS,
    to: now + DAY_MS,
    summary: selection.windowDays,
  };
}

/** The factory's figures for each of the last `count` weeks or months, oldest first. */
export function readFactoryOutcomeSeries(
  factoryId: string,
  period: FactoryOutcomePeriod,
  count: number,
  now: number = Date.now(),
): ResultAsync<FactoryOutcomeSeriesResponse, DomainError> {
  const ranges = lastPeriods(period, Math.min(count, MAX_OUTCOME_PERIODS[period]), now);
  const from = ranges[0]!.from;
  const to = ranges[ranges.length - 1]!.to;
  return runsStartedIn(factoryId, from, to).andThen((runs) =>
    factsOf(runs).map(({ scoresByRun, extras }) =>
      summarizeSeries(runs, period, ranges, now, scoresByRun, extras),
    ),
  );
}

const ENDED: ReadonlySet<string> = new Set(TERMINAL_STATES);

/**
 * Each run's cost (openspec factory-outcomes-over-time, D1): the one stored
 * when it ended, or the live sum of its threads while it has not; and the
 * stored cost of every thread that still exists, for the role groups.
 */
function costExtrasOf(runs: readonly FactoryRunView[]): ResultAsync<OutcomeExtras, DomainError> {
  const ids = [...new Set(runs.flatMap((run) => threadsOf(run)))];
  return threadCostsOf(ids)
    .mapErr((e) => internal(`Failed to read thread costs for outcomes: ${e.message}`))
    .map((threadCosts) => ({
      threadCosts,
      runCosts: new Map(
        runs.map((run) => [
          run.id,
          ENDED.has(run.state) ? run.costUsd : liveRunCost(run, threadCosts),
        ]),
      ),
    }));
}
