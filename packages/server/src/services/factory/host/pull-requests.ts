/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: domain
 *
 * A run's pull request on the factory's code host (openspec
 * factory-host-ports): its state, its CI, its reviews and comments, and its
 * merge. Part of `CodeHost` (`code-host.ts`). Every call names the pull
 * request and the factory's enabler, whose access caps the credential the
 * adapter uses.
 */

import type { ResultAsync } from 'neverthrow';

import type { HostAccessError } from './errors.js';
import type { FactoryLandingHost } from './landing.js';
import type {
  BaseChanges,
  BaseDistance,
  CiState,
  EnqueueResult,
  FailingCheck,
  HostRepoRef,
  MergeMethod,
  MergeQueueStanding,
  PullRequestComment,
  PullRequestFiles,
  UpdateBranchResult,
} from './types.js';

/** The pull request of a run, and whose access caps the token. */
export interface FactoryPullRequestRef {
  repo: HostRepoRef;
  number: number;
  /** The working branch, deleted after a merge when asked. */
  branch?: string;
  /** The factory's enabler. */
  userId: string;
  projectId: string;
}

export interface FactoryMergeOptions {
  method?: MergeMethod;
  deleteBranch?: boolean;
  /** Only these checks must be green (the flow's `wait_ci.required_checks`); all when absent. */
  requiredChecks?: readonly string[];
  /**
   * Merge exactly this commit (the one the regression proof proved): a direct
   * merge that the host refuses when the head moved.
   */
  sha?: string;
  /**
   * With `sha`: when the host refuses the direct merge for an unmet requirement
   * (a review, checks still running), enable auto-merge, but only when the host
   * holds the proof's check on the base branch, pinned to this App. Set only
   * when the check was published for `sha`.
   */
  autoMergeWhenHeld?: boolean;
  /**
   * With `sha`: when the host refuses the direct merge for an unmet
   * requirement, enable auto-merge for exactly that head, though no proof
   * holds it (a flow that asks for neither a review nor a proof).
   */
  autoMergeAtSha?: boolean;
  /**
   * The head reported no checks for the whole grace period: merge it as a
   * repository with no CI. Otherwise no checks is not green.
   */
  allowNoChecks?: boolean;
  /** Stops the wait before a merge the host failed to answer is tried again (the run was stopped). */
  signal?: AbortSignal;
}

/** The pull request's head now, what it merges into, and whether auto-merge is on. */
export interface FactoryPullHead {
  sha: string;
  baseRef: string;
  autoMerge: boolean;
}

/** A pull request's state with its head: what `prState` and `pullHead` say together. */
export interface FactoryPullState extends FactoryPullHead {
  state: 'open' | 'merged' | 'closed';
}

/** A regression proof's check run, published on its commit. */
export interface FactoryProofCheck {
  headSha: string;
  conclusion: 'success' | 'failure';
  title: string;
  summary: string;
}

/** A review verdict as it is put on the pull request. */
export interface FactoryReviewPublication {
  /** The reviewed commit. */
  sha: string;
  /** Whether the verdict allows a merge (the status' state). */
  allowsMerge: boolean;
  /**
   * The review comment (Markdown). Absent for a verdict carried to a commit
   * that only merges the base in: the pull request already has its comment,
   * and only the new head's status is set.
   */
  body?: string;
  /** The status' one-line description. */
  description: string;
}

export type FactoryMergeOutcome =
  /** Merged now (its requirements were met). */
  | { kind: 'merged'; method: MergeMethod; branchDeleted: boolean }
  /** The host merges it once its remaining requirements (e.g. reviews) are met. */
  | { kind: 'auto-merge-enabled'; method: MergeMethod }
  /** Not merged: its checks are not green. */
  | { kind: 'not-green'; ci: CiState }
  /** Not merged: the repository allows no merge method, or it stopped being mergeable. */
  | { kind: 'not-mergeable'; reason: string };

/** What a newer run of the same issue replaced: the issue, and the newer run's pull request. */
export interface FactoryReplacedBy {
  issueNumber: number | null;
  /** The newer run's pull request number, or null while it has none. */
  prNumber: number | null;
}

export type FactoryCloseOutcome =
  /** Closed now; `branchDeleted` is false when its branch could not be deleted. */
  | { kind: 'closed'; branchDeleted: boolean }
  /** Someone had closed it: only its branch was left to delete. */
  | { kind: 'already-closed'; branchDeleted: boolean }
  /** It was merged: nothing is closed and its branch is left alone. */
  | { kind: 'merged' };

/** One look at the merge queue: where the pull request stands, and its place (1 is next) while queued. */
export interface QueueReading {
  kind: MergeQueueStanding;
  position: number | null;
}

/** The host's merge queue: it tests a pull request on the current base and merges it. */
export interface FactoryHostMergeQueue {
  /** Whether the base branch `baseRef` requires the queue. */
  required(pr: FactoryPullRequestRef, baseRef: string): ResultAsync<boolean, HostAccessError>;
  /** Add the pull request to the queue, only while its head is `headSha`. */
  enqueue(pr: FactoryPullRequestRef, headSha: string): ResultAsync<EnqueueResult, HostAccessError>;
  /** Where the pull request stands in the queue, and its place there while queued. */
  state(pr: FactoryPullRequestRef): ResultAsync<QueueReading, HostAccessError>;
}

export interface FactoryPullRequests {
  /**
   * The merge queue's host for one enabler (openspec factory-integration D4):
   * every call uses the App token capped by that user's access, for writing.
   * Absent (tests): no batch queue; `merge` takes the serial path.
   */
  integrationFor?(owner: { userId: string; projectId: string }): FactoryLandingHost;
  /** Point the pull request at another base branch (a stacked run, once its blocker landed: D10). */
  retarget?(pr: FactoryPullRequestRef, base: string): ResultAsync<void, HostAccessError>;
  /**
   * The pull request's description: `create_pr` adds the closing line of the
   * run's issue when the agent left it out. Absent: it is left as it is.
   */
  body?: {
    /** The description now; empty when it has none. */
    read(pr: FactoryPullRequestRef): ResultAsync<string, HostAccessError>;
    /** Replace the whole description. */
    write(pr: FactoryPullRequestRef, body: string): ResultAsync<void, HostAccessError>;
  };
  /** With `required`, only those checks count (see `PullRequestCi.ciState`). */
  ciState(
    pr: FactoryPullRequestRef,
    required?: readonly string[],
  ): ResultAsync<CiState, HostAccessError>;
  /** Whether the pull request is still open, was merged, or was closed without a merge. */
  prState(pr: FactoryPullRequestRef): ResultAsync<'open' | 'merged' | 'closed', HostAccessError>;
  /**
   * Close, without merging, the pull request of a run that a newer run of its
   * issue replaced: a comment saying so, the close, then its branch (the pull
   * requests stacked on it move to its base first). A merged pull request is
   * left as it is. The caller has checked that the run was replaced.
   * Absent (tests): the close is refused.
   */
  closeReplaced?(
    pr: FactoryPullRequestRef,
    by: FactoryReplacedBy,
    /** Who closed it, for its activity: a member (default), or the factory itself after a merge. */
    origin?: 'user' | 'system',
  ): ResultAsync<FactoryCloseOutcome, HostAccessError>;
  /**
   * Take back what would merge the pull request without the factory: turn
   * its auto-merge off and remove it from the host's merge queue (a run the
   * member stopped). `merged` when the host had already merged it.
   * Absent (tests): nothing is taken back.
   */
  cancelMerge?(
    pr: FactoryPullRequestRef,
  ): ResultAsync<'cancelled' | 'none' | 'merged', HostAccessError>;
  /** The pull request's head commit now, its base branch, and whether auto-merge is on. */
  pullHead(pr: FactoryPullRequestRef): ResultAsync<FactoryPullHead, HostAccessError>;
  /**
   * `prState` and `pullHead` of many pull requests of one repository in one
   * host request; a number the host does not know is left out. Absent (tests):
   * the caller reads them one by one.
   */
  pullStates?(
    owner: Omit<FactoryPullRequestRef, 'number' | 'branch'>,
    numbers: readonly number[],
  ): ResultAsync<Map<number, FactoryPullState>, HostAccessError>;
  /**
   * `ciState` of many pull requests of one repository in one host request.
   * Absent (tests): the caller reads them one by one.
   */
  blockedCiStates?(
    owner: Omit<FactoryPullRequestRef, 'number' | 'branch'>,
    numbers: readonly number[],
  ): ResultAsync<Map<number, CiState>, HostAccessError>;
  /** The files the pull request changes, with their patches (the server's own checks read them). */
  changedFiles(pr: FactoryPullRequestRef): ResultAsync<PullRequestFiles, HostAccessError>;
  /**
   * Publish the proof as the `funny/regression-proof` check run, with a
   * server-only token that can write checks and nothing else.
   */
  publishProofCheck(
    pr: FactoryPullRequestRef,
    check: FactoryProofCheck,
  ): ResultAsync<void, HostAccessError>;
  /** How far `headSha` is behind (and ahead of) the base branch `baseRef`. */
  baseDistance(
    pr: FactoryPullRequestRef,
    baseRef: string,
    headSha: string,
  ): ResultAsync<BaseDistance, HostAccessError>;
  /**
   * Have the host bring the base branch into the pull request's branch, only
   * while its head is `headSha`. Tried again when
   * the host itself fails; `signal` stops that wait.
   */
  updateBranch(
    pr: FactoryPullRequestRef,
    headSha: string,
    signal?: AbortSignal,
  ): ResultAsync<UpdateBranchResult, HostAccessError>;
  /** The parents of a commit of the repository, first parent first. */
  commitParents(pr: FactoryPullRequestRef, sha: string): ResultAsync<string[], HostAccessError>;
  /** What the base branch gained that `headSha` does not have. */
  baseChanges(
    pr: FactoryPullRequestRef,
    headSha: string,
    baseRef: string,
  ): ResultAsync<BaseChanges, HostAccessError>;
  /**
   * The host's own merge queue, or null on a host that has none: no base then
   * requires one, and `merge` takes the factory's own path (openspec
   * factory-host-ports, D4).
   */
  queue: FactoryHostMergeQueue | null;
  /**
   * Put a review verdict on the pull request: a review comment that never
   * approves, then the `funny/review` status on the reviewed commit with a
   * server-only token. The comment failing is the error; `status` says whether
   * the status was set (false while the installation has not accepted
   * `statuses: write`).
   */
  publishReview(
    pr: FactoryPullRequestRef,
    review: FactoryReviewPublication,
  ): ResultAsync<{ status: boolean }, HostAccessError>;
  /**
   * Re-run the failed jobs of the workflow runs behind `checks` (checks a
   * limit of the host kept from running), with a server-only token that may re-run
   * CI jobs and nothing else. Answers how many workflow runs were asked;
   * a check that is not a job of the host's CI is skipped. Absent (tests): the
   * re-run is refused.
   */
  rerunBlockedChecks?(
    pr: FactoryPullRequestRef,
    checks: readonly FailingCheck[],
  ): ResultAsync<number, HostAccessError>;
  /** Merges only when the checks are green; otherwise answers `not-green` without acting. */
  merge(
    pr: FactoryPullRequestRef,
    options?: FactoryMergeOptions,
  ): ResultAsync<FactoryMergeOutcome, HostAccessError>;
  /**
   * What people and bots wrote on the pull request, and the factory's replies
   * (openspec factory-pr-comments). Absent (tests): comments are not read.
   */
  comments?: {
    list(pr: FactoryPullRequestRef): ResultAsync<PullRequestComment[], HostAccessError>;
    canWrite(pr: FactoryPullRequestRef, login: string): ResultAsync<boolean, HostAccessError>;
    replyInline(
      pr: FactoryPullRequestRef,
      commentId: number,
      body: string,
    ): ResultAsync<void, HostAccessError>;
    comment(pr: FactoryPullRequestRef, body: string): ResultAsync<void, HostAccessError>;
  };
}
