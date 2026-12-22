/**
 * How long `funny_run_checks` runs take, by kind and tool, so the checks that
 * cost agents the most time can be found. Timed from the first step's start to
 * the last step's end (`runCheck`'s `durationMs`): the wait for a place in the
 * checks queue is not included. Background runs run in another process
 * (`run-cli`) and are not recorded here.
 */

import { recordHistogram } from '../../lib/telemetry.js';
import type { CheckRunResult } from './runner.js';
import type { CheckPlan } from './toolchain.js';

export type CheckRunOutcome = 'passed' | 'failed' | 'cancelled' | 'timeout';

export function checkRunOutcome(result: CheckRunResult): CheckRunOutcome {
  if (result.stopped) return result.stopped;
  return result.exitCode === 0 ? 'passed' : 'failed';
}

/** Records `checks.run.duration` for a finished synchronous run. */
export function recordCheckRun(
  plan: Pick<CheckPlan, 'kind' | 'steps'>,
  result: CheckRunResult,
  record: typeof recordHistogram = recordHistogram,
): void {
  // A task plan (verify) runs several tools: one attribute value per set of tools, sorted.
  const tool = [...new Set(plan.steps.map((step) => step.tool))].sort().join(',') || 'unknown';
  record('checks.run.duration', Math.max(0, result.durationMs), {
    unit: 'ms',
    attributes: { kind: plan.kind, tool, outcome: checkRunOutcome(result) },
  });
}
