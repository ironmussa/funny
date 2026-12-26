/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The gates capability (openspec factory-step-capabilities, D2): what the
 * risk class of a commit and the merge gate (`landing/factory-merge-gate.ts`,
 * imported directly: it is pure) read about this factory.
 */

import type { FactoryAutoMerge, FactoryChangeKind } from '@funny/shared/contracts/factory';

/** The factory's settings the risk class and the merge gate read. */
export interface RunGatePolicy {
  /** The factory's own sensitive path globs (they make a change high risk). */
  sensitivePaths: readonly string[];
  /** The size limit of a low-risk change; null: the size gate is off. */
  maxLowRiskLines: number | null;
  /** The globs left out of a change's size. */
  sizeIgnoredPaths: readonly string[];
  /** Which reviewed changes the factory merges by itself. */
  autoMerge: FactoryAutoMerge;
  /** The largest adjustment an approval follows, in lines (0: only the same change). */
  approvalAdjustMaxLines: number;
}

/** The factory's gates for this run. */
export interface RunGates {
  policy: RunGatePolicy;
  /** Whether a member marked the run as a lint cleanup, read when a commit is classed. */
  lintCleanup(): Promise<boolean>;
  /**
   * The kind of change the run is taken as (a member's word, else triage's),
   * read when it is used: a member may correct it while the run waits.
   */
  changeKind(): Promise<FactoryChangeKind>;
  /**
   * Whether the run's pull request has a recorded comment the factory has not
   * acted on (openspec factory-pr-comments, D4): it holds the merge.
   */
  unhandledComments(): Promise<boolean>;
}
