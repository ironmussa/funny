/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The pull request capability (openspec factory-step-capabilities, D2): the
 * run's pull request, found from its branch and acted on with the App token
 * capped by the enabler.
 */

import type { Result } from 'neverthrow';

import type { FactoryGithubPort, FactoryPullRequestRef } from '../../github/index.js';

/** The run's pull request. */
export interface RunPullRequest {
  /** The pull request, once the run has one. */
  ref(): FactoryPullRequestRef | null;
  /** Its URL, once the run has one. */
  url(): string | null;
  /** The run found its pull request at `url`. */
  found(url: string): void;
  /** Comment on the pull request's conversation; fails when the run has none yet. */
  comment(body: string): Promise<Result<void, string>>;
  /** The pull request operations (head, files, checks, merge, …). */
  port: FactoryGithubPort['pullRequests'];
  /** The open pull request whose head is the run's branch, or null. */
  find(): ReturnType<FactoryGithubPort['findPullRequest']>;
  /** Whether the run's branch has commits its start does not. */
  branchAhead(): ReturnType<FactoryGithubPort['branchAhead']>;
  /** Point the pull request at another base branch; null: this host cannot. */
  retarget: ((base: string) => Promise<Result<void, string>>) | null;
  /** The branch the factory merges into; null: the runner picks the base. */
  defaultBranch: (() => PromiseLike<Result<string, { message: string }>>) | null;
  /**
   * The run's base as stored NOW (not the copy its attempt started with), when
   * GitHub says it does not exist; null when it exists or could not be read.
   * Null member: this host cannot tell.
   */
  missingBase: (() => Promise<string | null>) | null;
  /** The branch the run starts from when a send chose another than its base; null: its base. */
  startBranch: string | null;
}
