/**
 * A factory run's branch flow (issue #618): the branch its agent pushes, the
 * branch its pull request merges into, and whether that flow has a problem the
 * board must show. Decided once, on the server, from the stored run; the board
 * and the agent's factory tools only word it. Browser-safe.
 */

/**
 * Why a run cannot go on because its base branch is gone from GitHub: the
 * text a parked run stores as its reason, and the board's wording of the
 * `base-missing` wait reason.
 */
export const factoryBaseMissingText = (branch: string): string =>
  `base branch \`${branch}\` no longer exists on GitHub`;

/** The branch a run's agent pushes and opens its pull request from. */
export const factoryRunBranch = (run: { id: string; issueNumber: number | null }): string =>
  run.issueNumber === null
    ? `factory/run-${run.id.slice(0, 8)}`
    : `factory/issue-${run.issueNumber}-${run.id.slice(0, 8)}`;

/** A problem with where a run's change goes. */
export type FactoryRunBranchProblem =
  /** Its pull request merges into `prBase`, not the run's base `baseBranch`. */
  | { kind: 'pr-base-mismatch'; prBase: string; baseBranch: string }
  /** The run's base `branch` no longer exists on GitHub (issue #604). */
  | { kind: 'base-missing'; branch: string };

export type FactoryRunBranchProblemKind = FactoryRunBranchProblem['kind'];

/** What `factoryRunBranchProblem` reads of a stored run. */
export interface FactoryRunBranchFlowInput {
  baseBranch: string | null;
  prBase: string | null;
  /** Why a queued run waits; `base-missing` carries the branch as `detail`. */
  waitReason: { kind: string; detail?: string } | null;
  /** The stored reason; a run parked on a missing base stores `factoryBaseMissingText`. */
  failureReason: string | null;
  /** While stacked on a blocker that has not landed, its pull request targets the blocker's branch. */
  stackedOn: { branch: string; retargeted: boolean } | null;
}

/**
 * The branch a run's pull request should merge into now: its blocker's branch
 * while stacked on one that has not landed, else its own base (null when not
 * decided yet).
 */
function expectedPrBase(run: FactoryRunBranchFlowInput): string | null {
  if (run.stackedOn && !run.stackedOn.retargeted) return run.stackedOn.branch;
  return run.baseBranch;
}

/** The branch a run's base is missing on GitHub, as the server recorded it; null otherwise. */
function missingBaseOf(run: FactoryRunBranchFlowInput): string | null {
  if (run.waitReason?.kind === 'base-missing') return run.waitReason.detail || run.baseBranch;
  if (run.baseBranch && run.failureReason === factoryBaseMissingText(run.baseBranch)) {
    return run.baseBranch;
  }
  return null;
}

/**
 * The run's branch-flow problem, or null: its base gone from GitHub first
 * (nothing can merge there), else a pull request that merges somewhere other
 * than where the run should.
 */
export function factoryRunBranchProblem(
  run: FactoryRunBranchFlowInput,
): FactoryRunBranchProblem | null {
  const missing = missingBaseOf(run);
  if (missing) return { kind: 'base-missing', branch: missing };
  const expected = expectedPrBase(run);
  if (run.prBase && expected && run.prBase !== expected) {
    return { kind: 'pr-base-mismatch', prBase: run.prBase, baseBranch: expected };
  }
  return null;
}
