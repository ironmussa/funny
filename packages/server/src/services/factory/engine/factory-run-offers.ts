/**
 * A run as the server shows it to a reader (the board, the agent's tools):
 * its stored reason decoded, the controls it offers now, whether it is in
 * delivery and its branch flow (head branch, problem), decided from the
 * stored run (openspec factory-run-vocabulary). Readers word them; they do
 * not decide them again.
 */

import {
  decodeFactoryRunReason,
  factoryRunBranchProblem,
  isFactoryRunInDelivery,
  offeredFactoryRunControls,
  type FactoryRunBranchProblem,
  type FactoryRunControl,
  type FactoryRunReason,
} from '@funny/shared/contracts/factory';

import { factoryRunBranch, type FactoryRunView } from '../runs/index.js';
import { replacementOf } from './factory-replaced-pr.js';

/** What a reader gets besides the stored run. */
export interface FactoryRunOffers {
  reason: FactoryRunReason | null;
  controls: FactoryRunControl[];
  /** Whether it waits on its open pull request (`isFactoryRunInDelivery`, openspec factory-delivery). */
  delivery: boolean;
  /** The branch its agent pushes (`factoryRunBranch`), so a reader never derives it. */
  headBranch: string;
  /** A problem with where its change goes (`factoryRunBranchProblem`, issue #618), or null. */
  branchProblem: FactoryRunBranchProblem | null;
}

/**
 * `run` with its reason and controls. `siblings` are runs of its factory: a
 * newer run of the same issue among them replaced it (`close-replaced-pr`).
 */
export function withRunOffers<R extends FactoryRunView>(
  run: R,
  siblings: readonly R[],
): R & FactoryRunOffers {
  const replacement = replacementOf(run, siblings);
  return {
    ...run,
    reason: decodeFactoryRunReason(run.failureReason),
    controls: offeredFactoryRunControls(run, {
      replacement: replacement ? { prUrl: replacement.prUrl } : null,
    }),
    delivery: isFactoryRunInDelivery(run),
    headBranch: factoryRunBranch(run),
    branchProblem: factoryRunBranchProblem(run),
  };
}

/** Every run with its offers, each judged against the runs of its own factory in the list. */
export function withRunsOffers<R extends FactoryRunView>(
  runs: readonly R[],
): Array<R & FactoryRunOffers> {
  const byFactory = new Map<string, R[]>();
  for (const run of runs) {
    const same = byFactory.get(run.factoryId);
    if (same) same.push(run);
    else byFactory.set(run.factoryId, [run]);
  }
  return runs.map((run) => withRunOffers(run, byFactory.get(run.factoryId) ?? []));
}
