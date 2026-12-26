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

import { err, type Result } from 'neverthrow';

import type { FactoryHost, FactoryPullRequestRef } from '../../host/index.js';

/** The description of the run's pull request; both fail while the run has none. */
export interface RunPullRequestBody {
  read(): Promise<Result<string, string>>;
  /** Replace the whole description. */
  write(body: string): Promise<Result<void, string>>;
}

/** The host's `body` operations on the pull request `ref` names when they are called. */
export function runPullRequestBody(
  port: FactoryHost['pullRequests'],
  ref: RunPullRequest['ref'],
): RunPullRequestBody | null {
  const body = port.body;
  if (!body) return null;
  const none = 'the run has no pull request';
  return {
    read: async () => {
      const pr = ref();
      return pr ? body.read(pr).mapErr((e) => e.message) : err(none);
    },
    write: async (text) => {
      const pr = ref();
      return pr ? body.write(pr, text).mapErr((e) => e.message) : err(none);
    },
  };
}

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
  port: FactoryHost['pullRequests'];
  /** The open pull request whose head is the run's branch, or null. */
  find(): ReturnType<FactoryHost['findPullRequest']>;
  /** Whether the run's branch has commits its start does not. */
  branchAhead(): ReturnType<FactoryHost['branchAhead']>;
  /** Point the pull request at another base branch; null: this host cannot. */
  retarget: ((base: string) => Promise<Result<void, string>>) | null;
  /** Its description; null: this host cannot read and edit it. */
  body: RunPullRequestBody | null;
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
