/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * A factory's figures per calendar period (openspec factory-outcomes-over-time,
 * D3): runs bucketed by the period they started in, each period summed with
 * the per-run arithmetic of the breakdown (`summarizeRunSet`). An empty period
 * is present with no figures; a period that can still change is open.
 */

import type { FactoryRunState } from '@funny/shared/contracts/factory';
import type {
  FactoryOutcomePeriod,
  PeriodRange,
} from '@funny/shared/contracts/factory-outcome-periods';
import type {
  FactoryOutcomePeriodRow,
  FactoryOutcomeSeriesResponse,
} from '@funny/shared/contracts/factory-outcomes';
import { FACTORY_RUN_ENDED_STATES } from '@funny/shared/contracts/factory-run-vocabulary';
import type { FactoryScoreRecord } from '@funny/shared/contracts/factory-scorers';

import {
  flowVersionOf,
  implementingStepOf,
  summarizeRunSet,
  type OutcomeExtras,
  type OutcomeRun,
} from './summarize-outcomes.js';

const ENDED: ReadonlySet<FactoryRunState> = new Set(FACTORY_RUN_ENDED_STATES);

function modelOf(run: OutcomeRun): string | null {
  const step = implementingStepOf(run);
  if (!step?.provider) return null;
  return step.model ? `${step.provider}/${step.model}` : step.provider;
}

function sortedDistinct(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))].sort();
}

/**
 * Whether a period's figures can still change: it has not ended, one of its
 * runs has not ended, or one of its merges is still watched (`watchingRunIds`).
 */
function isOpen(
  range: PeriodRange,
  runs: readonly OutcomeRun[],
  now: number,
  watchingRunIds: ReadonlySet<string> | undefined,
): boolean {
  if (range.to > now) return true;
  return runs.some((run) => !ENDED.has(run.state) || watchingRunIds?.has(run.id) === true);
}

export function summarizeSeries(
  runs: readonly OutcomeRun[],
  period: FactoryOutcomePeriod,
  ranges: readonly PeriodRange[],
  now: number,
  scoresByRun?: ReadonlyMap<string, readonly FactoryScoreRecord[]>,
  extras: OutcomeExtras = {},
): FactoryOutcomeSeriesResponse {
  const periods = ranges.map((range): FactoryOutcomePeriodRow => {
    const inPeriod = runs.filter((run) => {
      const started = Date.parse(run.startedAt);
      return Number.isFinite(started) && started >= range.from && started < range.to;
    });
    return {
      start: new Date(range.from).toISOString(),
      end: new Date(range.to).toISOString(),
      empty: inPeriod.length === 0,
      open: isOpen(range, inPeriod, now, extras.watchingRunIds),
      figures: summarizeRunSet(inPeriod, scoresByRun, extras),
      flowVersions: sortedDistinct(inPeriod.map(flowVersionOf)),
      models: sortedDistinct(inPeriod.map(modelOf)),
    };
  });
  return { period, periods };
}
