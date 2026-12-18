/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Deterministic sampling and daily-cap sweep planning for post-merge scorers
 * (openspec factory-definition-and-measurement, D5).
 */

import { createHash } from 'node:crypto';

import {
  DEFAULT_DAILY_SCORER_CAP,
  type FactoryScorerDefinition,
} from '@funny/shared/contracts/factory-scorers';

/**
 * Decide deterministically whether `(runId, scorerName)` is sampled for
 * `samplingRate` (0–100). Stable across server restarts.
 */
export function shouldSampleRun(runId: string, scorerName: string, samplingRate: number): boolean {
  if (samplingRate <= 0) return false;
  if (samplingRate >= 100) return true;
  const digest = createHash('sha256').update(`${runId}\0${scorerName}`).digest();
  const bucket = digest.readUInt32BE(0) % 100;
  return bucket < samplingRate;
}

export function scorerMatchesRun(
  scorer: FactoryScorerDefinition,
  executedSteps: ReadonlySet<string>,
): boolean {
  if (scorer.target === 'run') return true;
  return scorer.target.some((step) => executedSteps.has(step));
}

export interface ScorerSweepPlan {
  toScore: FactoryScorerDefinition[];
  notSampled: FactoryScorerDefinition[];
}

export function planScorerSweep(input: {
  runId: string;
  executedSteps: ReadonlySet<string>;
  scorers: readonly FactoryScorerDefinition[];
  claimedToday: number;
  dailyCap?: number;
  ignoreSampling?: boolean;
}): ScorerSweepPlan {
  const cap = input.dailyCap ?? DEFAULT_DAILY_SCORER_CAP;
  let remaining = Math.max(0, cap - input.claimedToday);
  const toScore: FactoryScorerDefinition[] = [];
  const notSampled: FactoryScorerDefinition[] = [];

  for (const scorer of input.scorers) {
    if (!scorerMatchesRun(scorer, input.executedSteps)) continue;
    const sampled =
      input.ignoreSampling || shouldSampleRun(input.runId, scorer.name, scorer.sampling_rate);
    if (sampled && remaining > 0) {
      toScore.push(scorer);
      remaining -= 1;
    } else {
      notSampled.push(scorer);
    }
  }

  return { toScore, notSampled };
}
