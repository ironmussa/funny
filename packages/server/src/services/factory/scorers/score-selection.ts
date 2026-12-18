/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which live run a factory scores next (openspec factory-outcomes-over-time,
 * D7/D8): the oldest run that ended inside the last 14 days in an outcome a
 * scorer grades, with no score of that scorer for that outcome yet. A run
 * that ended without merging waits 24 hours first, so an attempt about to be
 * retried is not graded. Pure.
 */

import {
  FACTORY_SCORED_OUTCOMES,
  type FactoryScoredOutcome,
  type FactoryScoreRecord,
  type FactoryScorerDefinition,
} from '@funny/shared/contracts/factory-scorers';

import { scorerMatchesRun } from './sampling.js';

const HOUR_MS = 60 * 60 * 1000;
/** How far back live runs are scored: a first scorer does not grade the whole history. */
export const SCORE_HORIZON_MS = 14 * 24 * HOUR_MS;
/** How long a run that did not merge stays ended before it is graded. */
const NOT_MERGED_GRACE_MS = 24 * HOUR_MS;

/** What the selection reads of a run. */
export interface ScorableRun {
  id: string;
  state: string;
  completedAt: string | null;
  /** The flow steps it ran, for a scorer that targets steps. */
  steps: readonly string[];
}

export interface ScoreDue {
  run: ScorableRun;
  scorer: FactoryScorerDefinition;
  gradedState: FactoryScoredOutcome;
}

function scoredOutcomeOf(state: string): FactoryScoredOutcome | null {
  return FACTORY_SCORED_OUTCOMES.find((outcome) => outcome === state) ?? null;
}

/** Whether `run` ended long enough ago, and recently enough, to be graded now. */
function isDue(run: ScorableRun, outcome: FactoryScoredOutcome, now: number): boolean {
  const ended = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  if (!Number.isFinite(ended) || ended < now - SCORE_HORIZON_MS) return false;
  return outcome === 'merged' || ended <= now - NOT_MERGED_GRACE_MS;
}

export function nextScoreDue(input: {
  runs: readonly ScorableRun[];
  scorers: readonly FactoryScorerDefinition[];
  scores: ReadonlyMap<string, readonly FactoryScoreRecord[]>;
  now: number;
}): ScoreDue | null {
  const oldestFirst = [...input.runs].sort(
    (a, b) => Date.parse(a.completedAt ?? '') - Date.parse(b.completedAt ?? ''),
  );
  for (const run of oldestFirst) {
    const outcome = scoredOutcomeOf(run.state);
    if (!outcome || !isDue(run, outcome, input.now)) continue;
    const existing = input.scores.get(run.id) ?? [];
    const steps = new Set(run.steps);
    const scorer = input.scorers.find(
      (candidate) =>
        candidate.outcomes.includes(outcome) &&
        scorerMatchesRun(candidate, steps) &&
        !existing.some(
          (score) => score.scorerName === candidate.name && score.gradedState === outcome,
        ),
    );
    if (scorer) return { run, scorer, gradedState: outcome };
  }
  return null;
}
