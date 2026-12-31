import type { AutomationRun } from '@funny/shared';

/** What a failed run's card offers first. */
export type RunSolution = 'solved' | 'retry-issues' | 'continue' | 'edit' | 'run-again';

/**
 * The first thing to try on a failed run. A run from before its cause was
 * stored, and any cause with nothing better, is run again. `canContinue`: its
 * thread is here and was cut, so going on with it ends the run.
 */
export function runSolution(
  run: Pick<AutomationRun, 'failure' | 'canRetryIssues' | 'solvedBy'>,
  canContinue: boolean,
): RunSolution {
  if (run.solvedBy) return 'solved';
  if (run.canRetryIssues) return 'retry-issues';
  if (run.failure === 'interrupted' && canContinue) return 'continue';
  if (run.failure === 'check' || run.failure === 'settings') return 'edit';
  return 'run-again';
}
