/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Reads a factory's runs and step timings over a rolling window and computes
 * its outcome breakdown (openspec factory-definition-and-measurement, D1).
 */

import type {
  FactoryOutcomesResponse,
  FactoryOutcomesWindow,
} from '@funny/shared/contracts/factory-outcomes';
import { internal, type DomainError } from '@funny/shared/errors';
import { and, eq, gte } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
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
import { summarizeOutcomes, type OutcomeExtras } from './summarize-outcomes.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const dbError = (message: string) => (cause: unknown) =>
  internal(`${message}: ${cause instanceof Error ? cause.message : String(cause)}`);

/**
 * Compute the outcome breakdown for one factory over the last `windowDays`
 * days. Reads every run of the factory in the window directly from storage,
 * independent of run-list filters or pagination.
 */
export function readFactoryOutcomes(
  factoryId: string,
  windowDays: FactoryOutcomesWindow,
  now: number = Date.now(),
): ResultAsync<FactoryOutcomesResponse, DomainError> {
  const cutoffIso = new Date(now - windowDays * DAY_MS).toISOString();
  return ResultAsync.fromPromise(
    db
      .select()
      .from(factoryRuns)
      .where(and(eq(factoryRuns.factoryId, factoryId), gte(factoryRuns.startedAt, cutoffIso))),
    dbError('Failed to read factory runs for outcomes'),
  ).andThen((rows) => {
    const runs = rows.map(toView);
    if (runs.length === 0) {
      return ResultAsync.fromSafePromise(
        Promise.resolve<FactoryOutcomesResponse>({
          windowDays,
          totalRuns: 0,
          groups: [],
        }),
      );
    }
    const runIds = runs.map((run) => run.id);
    const scoresRepo = createFactoryScoresRepository();
    return ResultAsync.combine([
      stepTimingsFor(runIds, dbError('Failed to read step timings for outcomes')),
      scoresRepo
        .listForRuns(runIds)
        .mapErr((e) => internal(`Failed to read factory scores for outcomes: ${e.message}`)),
      costExtrasOf(runs),
      readGateOutcomesForRuns(runIds).mapErr((e) =>
        internal(`Failed to read gate outcomes for outcomes: ${e.message}`),
      ),
    ]).map(([timingsByRun, scoresByRun, extras, gateRecords]) =>
      summarizeOutcomes(runs, timingsByRun, windowDays, now, scoresByRun, {
        ...extras,
        gateRecords,
      }),
    );
  });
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
