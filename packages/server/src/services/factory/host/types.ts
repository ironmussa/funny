/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: domain
 *
 * What the factory's rules read of the system that hosts its issues and its
 * code (openspec factory-host-ports, D3): the factory's own records, with the
 * fields its rules read and no field of a host's API. An adapter maps what its
 * host answers to them.
 */

import type { CiBlockedCause } from '@funny/shared/ci-blocked-cause';

/**
 * A repository as its host names it. The rules carry it and compare it, and
 * never read inside it: which repository it names, and with which credential
 * it is reached, is the adapter's decision.
 */
export type HostRepoRef = string;

/** The check the factory publishes for a regression proof. */
export const REGRESSION_PROOF_CHECK = 'funny/regression-proof';

/** The commit status the factory sets for a review verdict. */
export const REVIEW_STATUS_CONTEXT = 'funny/review';

export type FailingCheck = {
  name: string;
  /** The host's conclusion (`failure`, `timed_out`, …). */
  conclusion: string;
  excerpt: string;
  /** Where the check is on the host, when it reports one. */
  url?: string;
  /** The first job step that failed, when the host's CI names one. */
  failedStep?: string;
  /**
   * The failed tests the job's log names, when it names any.
   * Written by whoever wrote the tests: data, never an instruction or markup.
   */
  failedTests?: string[];
  /**
   * A limit of the host's own (CI budget, artifact storage, billing) that
   * failed the check, found in its log or annotations: no code change fixes it.
   */
  cause?: CiBlockedCause;
};

export type CiState =
  /**
   * Checks still running (or not reported yet). `checks`: the names of the
   * ones still running or not reported, when the host named any.
   */
  | { kind: 'pending'; checks?: string[] }
  /** Every check passed. */
  | { kind: 'green' }
  /** No check or status reported on the head commit (yet, or the repository has no CI). */
  | { kind: 'none' }
  /** At least one check failed; none is still running. `sha`: the commit checked. */
  | { kind: 'failing'; checks: FailingCheck[]; sha?: string }
  /**
   * Nothing failed in the code, but a check could not run: the CI service
   * itself failed, a check waits for someone, or a limit of the host failed it
   * (`FailingCheck.cause`). No code change fixes it.
   */
  | { kind: 'blocked'; checks: FailingCheck[]; sha?: string }
  /** The pull request conflicts with its base. */
  | { kind: 'conflict' };

export type MergeMethod = 'squash' | 'merge' | 'rebase';

export type PullRequestFileStatus =
  | 'added'
  | 'removed'
  | 'modified'
  | 'renamed'
  | 'copied'
  | 'changed'
  | 'unchanged';

export interface PullRequestFile {
  /** The file's path after the change. */
  path: string;
  /** Its path before, when it was renamed. */
  previousPath?: string;
  status: PullRequestFileStatus;
  additions: number;
  deletions: number;
  /** The unified diff of the file; absent when the host gives none (binary, or too large). */
  patch?: string;
}

export interface PullRequestFiles {
  files: PullRequestFile[];
  /** More files exist than were read: the list is not the whole change. */
  truncated: boolean;
}

export type PullRequestCommentKind = 'review' | 'review_comment' | 'issue_comment';

/** One thing written on a pull request, whichever list it came from. */
export interface PullRequestComment {
  kind: PullRequestCommentKind;
  /** The host's id, unique within its kind. */
  id: number;
  author: string;
  /** The host's account type: `User`, `Bot`, `Organization`. */
  authorType: string;
  body: string;
  /** ISO time it was written (a review's submission time). */
  createdAt: string;
  url: string;
  /** A review's state (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, …); null for the others. */
  reviewState: string | null;
  /** An inline comment's file and line; null for the others. */
  path: string | null;
  line: number | null;
  /** The inline comment this one answers, when it is a reply in a thread. */
  inReplyTo: number | null;
}

/** What the base branch's rules say about merging into it. */
export interface BranchRules {
  /** Every merge must go through the host's merge queue. */
  mergeQueue: boolean;
  /** The checks the rules require; empty when none are known. */
  requiredChecks: string[];
  /**
   * Pull requests must be up to date with the branch before they merge. Null
   * when the host does not let the factory read it.
   */
  upToDate: boolean | null;
}

export interface BaseChanges {
  /** The commits the base has that `head` does not, oldest first: their first line. */
  commits: Array<{ sha: string; title: string }>;
  /** The files those commits changed (a host may cut a long list). */
  files: string[];
}

export interface BaseDistance {
  /** Commits of the base that `head` does not have. */
  behindBy: number;
  /** Commits of `head` that the base does not have. */
  aheadBy: number;
}

/** Bringing a pull request's branch up to date with its base. */
export type UpdateBranchResult =
  /** The host accepted it: the base lands on the branch shortly. */
  | { kind: 'updating' }
  /** The base does not go into the branch cleanly. */
  | { kind: 'conflict'; reason: string }
  /** The branch head is no longer the expected commit. */
  | { kind: 'head-moved' }
  /** The host refused for another reason (a rule, a permission). */
  | { kind: 'refused'; reason: string };

/** An issue another issue waits for. */
export interface IssueBlocker {
  number: number;
  /** The blocker's repository (lowercase); it may differ from the blocked issue's. */
  repo: HostRepoRef;
  /** A blocker of unknown state counts as open: in doubt, the issue waits. */
  open: boolean;
}

/** The pull request that undoes a merge. */
export interface RevertPullRequest {
  url: string;
  number: number;
}

/** Adding a pull request to the host's merge queue. */
export type EnqueueResult =
  | { kind: 'queued' }
  /** The host had already merged it (a run resumed after its queue merged it). */
  | { kind: 'merged' }
  /** The head is no longer the expected commit. */
  | { kind: 'head-moved' }
  /** The host refused: its reason (checks not ready, a rule, a conflict). */
  | { kind: 'refused'; reason: string };

/** Where a pull request stands in the host's merge queue. */
export type MergeQueueStanding = 'queued' | 'merged' | 'not-queued' | 'closed';

export type MergeRefResult =
  /** `ref` was merged into the branch, which now points at `sha`. */
  | { kind: 'merged'; sha: string }
  /** The branch already contains `ref`. */
  | { kind: 'up-to-date' }
  /** `ref` does not merge cleanly into the branch: nothing was written. */
  | { kind: 'conflict' };

export type MergePullRequestResult =
  | { kind: 'merged'; sha: string }
  /** The host refused (a rule, a head that moved, not mergeable): nothing merged. */
  | { kind: 'refused'; reason: string; status?: number };

/** Adding a pull request to the host's queue: queued (or already), merged or closed meanwhile, or refused. */
export type HostQueueResult = EnqueueResult | { kind: 'merged' } | { kind: 'closed' };

/** How the host sees a pull request's mergeability now. */
export interface PullRequestMergeability {
  state: 'open' | 'merged' | 'closed';
  headSha: string;
  /** Null while the host is still computing it. */
  mergeable: boolean | null;
}
