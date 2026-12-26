/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The issue capability (openspec factory-step-capabilities, D2): the run's
 * issue, read and written as the App with the token capped by the enabler.
 */

import type { Result } from 'neverthrow';

import type { FactoryIssueText } from '../../host/index.js';
import type { FactorySplitDeps } from '../../roles/index.js';

/** Why an issue is closed. */
export type IssueCloseReason = 'completed' | 'not_planned';

/** The run's issue. A run without one answers nothing and writes nothing. */
export interface RunIssue {
  /** The issue's labels (for `require_test: labels`). */
  labels: readonly string[];
  /** Its labels now (a person may change them while the run works); null when unreadable. */
  currentLabels(): Promise<readonly string[] | null>;
  /** The issue as text, for the read-only roles; null when unreadable. */
  text(): Promise<FactoryIssueText | null>;
  /** When the issue last changed, by GitHub's clock; null when unreadable. */
  updatedAt(): Promise<string | null>;
  /** Comment on the issue. */
  comment(body: string): Promise<Result<void, string>>;
  /** Close the issue; null: this host cannot. */
  close: ((reason: IssueCloseReason) => Promise<Result<void, string>>) | null;
  /** Hand the issue back to a person after a run that ended with no change. Best effort. */
  release(): Promise<void>;
  /** Take only the factory's label off the issue, so it is not admitted again. */
  dropLabel(): Promise<void>;
  /** Open a too-large issue's parts as issues; null: comment the split. */
  split: FactorySplitDeps | null;
}
