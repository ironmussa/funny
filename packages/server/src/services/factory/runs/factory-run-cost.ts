/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: application
 *
 * A run's cost (openspec factory-outcomes-over-time, D1): the sum of
 * `threads.cost` over its implementing and role threads, written to
 * `factory_runs.cost_usd` when the run ends so its history survives the
 * deletion of its threads. A sum of zero is "not recorded" (null): a provider
 * that reports no cost must not look free. Scoring threads are not threads of
 * the run (`threadsOf`), so they are left out.
 */

import { errorMessage } from '@funny/shared/errors';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns, threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { noticeFactoryChange } from '../notices/index.js';
import {
  storage,
  TERMINAL_STATES,
  threadsOf,
  toView,
  type FactoryRunsError,
  type FactoryRunView,
} from './factory-runs-model.js';

/** The run's cost from its threads' costs: their sum, or null when none reported one. */
export function runCost(threadCosts: readonly number[]): number | null {
  let sum = 0;
  for (const cost of threadCosts) if (Number.isFinite(cost) && cost > 0) sum += cost;
  return sum > 0 ? sum : null;
}

/** The stored cost of each of `threadIds` that still exists (a deleted thread is absent). */
export function threadCostsOf(
  threadIds: readonly string[],
): ResultAsync<Map<string, number>, FactoryRunsError> {
  if (threadIds.length === 0) return okAsync(new Map());
  return ResultAsync.fromPromise(
    db
      .select({ id: threads.id, cost: threads.cost })
      .from(threads)
      .where(inArray(threads.id, [...threadIds])),
    storage,
  ).map((rows) => new Map(rows.map((row) => [row.id, row.cost])));
}

/** The live cost of a run from the threads that still exist (for a run that has not ended). */
export function liveRunCost(
  run: Parameters<typeof threadsOf>[0],
  costs: ReadonlyMap<string, number>,
): number | null {
  return runCost(threadsOf(run).map((id) => costs.get(id) ?? 0));
}

/**
 * Write the cost of an ended run from its threads: a compare-and-set on its
 * state being ended, so a run reopened meanwhile is left alone (its next end
 * writes it again). A run that ends again after a retry overwrites the
 * column: its implementing thread's cost is cumulative. Never fails the
 * caller: a failure is logged and the start-up pass tries again when the
 * column is still empty.
 */
export function recordRunCost(runId: string): ResultAsync<void, never> {
  const written = ResultAsync.fromPromise(
    db.select().from(factoryRuns).where(eq(factoryRuns.id, runId)),
    storage,
  ).andThen((rows) => {
    const row = rows[0];
    if (!row) return okAsync(undefined);
    const run = toView(row);
    return threadCostsOf(threadsOf(run)).andThen((costs) =>
      ResultAsync.fromPromise(
        db
          .update(factoryRuns)
          .set({ costUsd: liveRunCost(run, costs) })
          .where(and(eq(factoryRuns.id, runId), inArray(factoryRuns.state, [...TERMINAL_STATES])))
          .returning({ id: factoryRuns.id, factoryId: factoryRuns.factoryId }),
        storage,
      ).map((written) => {
        if (written.length > 0)
          noticeFactoryChange({ factoryId: written[0].factoryId, runId, kind: 'run' });
      }),
    );
  });
  return written.orElse((error) => {
    log.warn('Issue factory could not record a run cost', {
      namespace: 'factory',
      runId,
      error: error.message,
    });
    return okAsync(undefined);
  });
}

/**
 * The start-up pass (D1 migration plan): every ended run without a cost gets
 * the sum of the threads that still exist, by compare-and-set on
 * `cost_usd IS NULL`, so several server processes write it once. A run whose
 * threads are gone, or reported no cost, stays not recorded. Resolves how
 * many runs it wrote.
 */
export async function backfillEndedRunCosts(): Promise<number> {
  try {
    const rows = await db
      .select()
      .from(factoryRuns)
      .where(and(isNull(factoryRuns.costUsd), inArray(factoryRuns.state, [...TERMINAL_STATES])));
    let written = 0;
    for (const row of rows) {
      written += await backfillOne(toView(row));
    }
    if (written > 0) {
      log.info('Issue factory recorded the cost of ended runs', { namespace: 'factory', written });
    }
    return written;
  } catch (cause) {
    log.warn('Issue factory run cost backfill failed', {
      namespace: 'factory',
      error: errorMessage(cause),
    });
    return 0;
  }
}

async function backfillOne(run: FactoryRunView): Promise<number> {
  const costs = await threadCostsOf(threadsOf(run));
  if (costs.isErr()) return 0;
  const cost = liveRunCost(run, costs.value);
  if (cost === null) return 0;
  const updated = await db
    .update(factoryRuns)
    .set({ costUsd: cost })
    .where(and(eq(factoryRuns.id, run.id), isNull(factoryRuns.costUsd)))
    .returning({ id: factoryRuns.id });
  return updated.length;
}
