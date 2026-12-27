/**
 * The public entry of the factory's `host` module (openspec
 * factory-host-ports): the two ports the factory reaches its host through,
 * `IssueTracker` and `CodeHost`, and the records its rules read of it. The
 * module imports no other module of the factory; an adapter (`github/`)
 * implements the ports, and `engine` is the only module that picks one.
 */
import type { CodeHost } from './code-host.js';
import type { IssueTracker } from './issue-tracker.js';

export {
  RERUN_INTERVAL_MS,
  blockedAtHead,
  blockedByHostLimit,
  nextBlockedCiStep,
  type BlockedCiStep,
} from './blocked-ci.js';
export { withClosingReference, withoutCodeSpans } from './closing-reference.js';
export type {
  BranchCommit,
  CodeHost,
  FactoryPullRequestFound,
  ProposedFile,
  PullRequestLookup,
  RepoEntry,
} from './code-host.js';
export type {
  HostAccessError,
  HostAccessErrorKind,
  HostCallError,
  HostCallErrorKind,
} from './errors.js';
export type {
  FactoryIssue,
  FactoryIssueDetail,
  FactoryIssueText,
  FactoryRepoReader,
  IssueActivity,
  IssueAuthorRole,
  IssueListPage,
  IssueListQuery,
  IssueTracker,
  MarkedIssue,
  SubIssue,
  SubIssues,
  TrackerIssue,
} from './issue-tracker.js';
export { issueInputs, issueInstruction } from './issue-text.js';
export type { FactoryLandingHost } from './landing.js';
export type {
  FactoryLaneBranches,
  FactoryLaneReportReads,
  LaneChangedFile,
  LaneCheckRun,
  LaneOwnCommit,
  LanePickPair,
} from './lanes.js';
export type {
  FactoryCloseOutcome,
  FactoryHostMergeQueue,
  FactoryMergeOptions,
  FactoryMergeOutcome,
  FactoryProofCheck,
  FactoryPullRequestRef,
  FactoryPullRequests,
  FactoryPullState,
  FactoryReplacedBy,
  QueueReading,
} from './pull-requests.js';
export { prNumberOf } from './pull-request-url.js';
export { type ReviewOfState, reviewStateOf } from './review-state.js';
export { REGRESSION_PROOF_CHECK, REVIEW_STATUS_CONTEXT } from './types.js';
export type {
  BaseChanges,
  BranchRules,
  CiState,
  FailingCheck,
  IssueBlocker,
  MergeMethod,
  MergeRefResult,
  PullRequestComment,
  PullRequestFile,
  PullRequestFiles,
} from './types.js';

/**
 * Both ports of one factory. One adapter may serve both, as GitHub's does;
 * they are two types because issues in one system and code in another is the
 * likeliest other arrangement.
 */
export type FactoryHost = IssueTracker & CodeHost;
