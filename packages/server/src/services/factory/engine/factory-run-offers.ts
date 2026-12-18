/**
 * A run as the server shows it to a reader (the board, the agent's tools):
 * its stored reason decoded, the controls it offers now, whether it is in
 * delivery, what it waits for and its branch flow (head branch, problem), decided from the
 * stored run (openspec factory-run-vocabulary, factory-run-waits). Readers word them; they do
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
import type { FactoryMergeCheck } from '@funny/shared/contracts/factory-outcomes';
import {
  factoryRunActiveWait,
  NO_FACTORY_RUN_WAIT_CONTEXT,
  type FactoryRunWait,
} from '@funny/shared/contracts/factory-run-waits';

import { createMergeChecksStore, mergeCheckView } from '../durability/index.js';
import { factoryRunBranch, type FactoryRunView } from '../runs/index.js';
import { replacementOf } from './factory-replaced-pr.js';
import { readFactoryRunWaitFacts, type FactoryRunWaitFacts } from './factory-run-wait-facts.js';

/** What a reader gets besides the stored run. */
export interface FactoryRunOffers {
  reason: FactoryRunReason | null;
  controls: FactoryRunControl[];
  /** Whether it waits on its open pull request (`isFactoryRunInDelivery`, openspec factory-delivery). */
  delivery: boolean;
  /** What the admitted run waits for (`factoryRunActiveWait`), or null. */
  activeWait: FactoryRunWait | null;
  /** The branch its agent pushes (`factoryRunBranch`), so a reader never derives it. */
  headBranch: string;
  /** A problem with where its change goes (`factoryRunBranchProblem`, issue #618), or null. */
  branchProblem: FactoryRunBranchProblem | null;
  /**
   * Its merge durability result (openspec factory-outcomes-over-time), when
   * the reader looked it up; null when it was never watched.
   */
  mergeCheck?: FactoryMergeCheck | null;
}

/** The durability result of each run, read once; an unread store leaves them unknown (null). */
async function mergeChecksOf(
  runs: readonly FactoryRunView[],
): Promise<Map<string, FactoryMergeCheck>> {
  const merged = runs.flatMap((run) => (run.state === 'merged' ? [run.id] : []));
  const rows = await createMergeChecksStore().forRuns(merged);
  if (rows.isErr()) return new Map();
  return new Map([...rows.value].map(([runId, row]) => [runId, mergeCheckView(row)]));
}

/**
 * `run` with its reason and controls. `siblings` are runs of its factory: a
 * newer run of the same issue among them replaced it (`close-replaced-pr`).
 * `waits`: the merge lanes' state (`readFactoryRunWaitFacts`); a reader that
 * sends no `activeWait` passes `NO_FACTORY_RUN_WAIT_FACTS` on purpose.
 */
export function withRunOffers<R extends FactoryRunView>(
  run: R,
  siblings: readonly R[],
  waits: FactoryRunWaitFacts,
): R & FactoryRunOffers {
  const replacement = replacementOf(run, siblings);
  return {
    ...run,
    reason: decodeFactoryRunReason(run.failureReason),
    controls: offeredFactoryRunControls(run, {
      replacement: replacement ? { prUrl: replacement.prUrl } : null,
    }),
    delivery: isFactoryRunInDelivery(run),
    activeWait: factoryRunActiveWait(run, waits.get(run.id) ?? NO_FACTORY_RUN_WAIT_CONTEXT),
    headBranch: factoryRunBranch(run),
    branchProblem: factoryRunBranchProblem(run),
  };
}

/** Every run with its offers, each judged against the runs of its own factory in the list. */
function withRunsOffers<R extends FactoryRunView>(
  runs: readonly R[],
  waits: FactoryRunWaitFacts,
): Array<R & FactoryRunOffers> {
  const byFactory = new Map<string, R[]>();
  for (const run of runs) {
    const same = byFactory.get(run.factoryId);
    if (same) same.push(run);
    else byFactory.set(run.factoryId, [run]);
  }
  return runs.map((run) => withRunOffers(run, byFactory.get(run.factoryId) ?? [], waits));
}

/**
 * `withRunOffers` after a look at the merge lanes: what a single run answers
 * (a control's response), which the board writes over the listed run.
 */
export async function withRunOffersAndWaits<R extends FactoryRunView>(
  run: R,
  siblings: readonly R[],
): Promise<R & FactoryRunOffers> {
  const checks = await mergeChecksOf([run]);
  return {
    ...withRunOffers(run, siblings, await readFactoryRunWaitFacts([run, ...siblings])),
    mergeCheck: checks.get(run.id) ?? null,
  };
}

/**
 * `withRunsOffers` after one look at the merge lanes, so a run waiting for
 * its lane names the run that holds it. What the run lists answer.
 */
export async function withRunsOffersAndWaits<R extends FactoryRunView>(
  runs: readonly R[],
): Promise<Array<R & FactoryRunOffers>> {
  const checks = await mergeChecksOf(runs);
  return withRunsOffers(runs, await readFactoryRunWaitFacts(runs)).map((run) => ({
    ...run,
    mergeCheck: checks.get(run.id) ?? null,
  }));
}
