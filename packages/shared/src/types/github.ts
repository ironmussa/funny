// ─── GitHub ──────────────────────────────────────────────

export interface GitHubRepo {
  id: number;
  full_name: string;
  name: string;
  description: string | null;
  private: boolean;
  html_url: string;
  clone_url: string;
  language: string | null;
  updated_at: string;
  stargazers_count: number;
  default_branch: string;
  owner: {
    login: string;
    avatar_url: string;
  };
}

export interface GitHubIssue {
  number: number;
  title: string;
  state: 'open' | 'closed';
  body: string | null;
  created_at: string;
  updated_at: string;
  html_url: string;
  user: {
    login: string;
    avatar_url: string;
  } | null;
  labels: Array<{
    name: string;
    color: string;
  }>;
  comments: number;
  /** Who it is assigned to. Absent when not reported. */
  assignees?: Array<{ login: string; avatar_url: string }>;
  /** Its sub-issues and how many are closed, under GitHub's REST name. Absent when not reported. */
  sub_issues_summary?: { total: number; completed: number };
  /** How many OPEN issues block it, under GitHub's REST name. Absent when not reported. */
  issue_dependencies_summary?: { blocked_by: number };
  /**
   * Its planning status ("In review"). GitHub's categories are `backlog`,
   * `planned`, `started`, `completed`, `not_planned` and `duplicate`, and it may
   * add more. Null or absent where the repository has none.
   */
  status?: { name: string; category: string } | null;
  pull_request?: unknown;
}

export interface EnrichedGitHubIssue extends GitHubIssue {
  linkedBranch: string | null;
  linkedPR: { number: number; url: string; state: string } | null;
  suggestedBranchName: string;
}

export interface GitHubPR {
  number: number;
  title: string;
  body?: string | null;
  state: 'open' | 'closed';
  html_url: string;
  user: {
    login: string;
    avatar_url: string;
  } | null;
  created_at: string;
  updated_at: string;
  head: { ref: string; label: string; sha?: string };
  base: { ref: string; label: string };
  draft: boolean;
  labels: Array<{
    name: string;
    color: string;
  }>;
  /** Users assigned to the PR. Populated by both the list and search endpoints. */
  assignees?: Array<{
    login: string;
    avatar_url: string;
  }>;
  /**
   * Users whose review was requested. Only the `/pulls` list endpoint carries
   * these — the GitHub Search API omits them, so search-mode results leave this
   * undefined even though `review-requested:` filtering still works server-side.
   */
  requested_reviewers?: Array<{
    login: string;
    avatar_url: string;
  }>;
  /** Number of commits currently in the pull request. Present when the list endpoint can resolve it. */
  commits?: number;
  merged_at: string | null;
  /** Last commit currently at the PR head. Present when the list endpoint can resolve head.sha. */
  last_commit?: PRCommit | null;
}

/** A user reference used to populate the PR filter dropdowns. */
export interface GitHubUserRef {
  login: string;
  avatar_url: string;
}

/**
 * Options used to populate the PR filter UI: the repo's labels and its
 * assignable users (collaborators/org members) — the latter feeds the author,
 * assignee, and reviewer pickers.
 */
export interface PRFilterOptions {
  labels: Array<{ name: string; color: string }>;
  users: GitHubUserRef[];
}

/**
 * Unified PR sort key understood by both the list and search endpoints. The
 * backend translates each key into the per-endpoint GitHub params
 * (`sort`+`direction` for `/pulls`, `sort`+`order` for `/search/issues`).
 */
export type PRSortKey =
  | 'newest'
  | 'oldest'
  | 'recently-updated'
  | 'least-recently-updated'
  | 'most-commented';

/**
 * Options used to populate the Issues filter UI, as on GitHub's issue list:
 * the repo's labels, assignable users (author and assignee pickers), open
 * milestones, issue types and the projects linked to the repository. Types and
 * projects need a token (projects also the `read:project` scope); without one
 * they come back empty.
 */
export interface IssueFilterOptions {
  labels: Array<{ name: string; color: string }>;
  users: GitHubUserRef[];
  milestones: Array<{ title: string }>;
  /** `color` is GitHub's issue type color name (`RED`, `BLUE`, …). */
  types: Array<{ name: string; color: string }>;
  /** `owner/number` is what the `project:` search qualifier takes. */
  projects: Array<{ owner: string; number: number; title: string }>;
}

// ─── PR Detail (rich data for PR Summary Card) ───────────

export type CICheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | 'stale'
  /** Actions only: the run could not start (e.g. an invalid workflow file). */
  | 'startup_failure'
  | null;

export interface CICheck {
  id: number;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: CICheckConclusion;
  html_url: string | null;
  started_at: string | null;
  completed_at: string | null;
  /** The GitHub App that runs the check: GitHub Actions, or a service such as CodeRabbit. */
  app_name: string | null;
  app_logo_url?: string | null;
  /** The Actions workflow the check is a job of, and the event that started it. */
  workflow_name?: string | null;
  event?: string | null;
  /** What the app says about the result in one line (`42 jobs · 29m`). */
  title?: string | null;
}

/**
 * `mergeable` means nothing is left to do before the merge. `blocked` has no conflicts, but
 * waits for something: a check, a review, the repository's rules, or it is a draft.
 */
export type MergeableState = 'mergeable' | 'blocked' | 'conflicting' | 'unknown';
/** `REVIEW_REQUIRED`: the repository's rules ask for it. `REVIEW_REQUESTED`: only a person did. */
export type ReviewDecision =
  | 'APPROVED'
  | 'CHANGES_REQUESTED'
  | 'REVIEW_REQUIRED'
  | 'REVIEW_REQUESTED'
  | null;

export interface PRDetail {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  draft: boolean;
  merged: boolean;
  mergeable_state: MergeableState;
  html_url: string;
  additions: number;
  deletions: number;
  changed_files: number;
  commits: number;
  head: { ref: string; sha: string };
  base: { ref: string };
  user: { login: string; avatar_url: string } | null;
  review_decision: ReviewDecision;
  checks: CICheck[];
  checks_passed: number;
  checks_failed: number;
  checks_pending: number;
  created_at: string;
  updated_at: string;
  /** Last commit currently at the PR head. Present when the detail endpoint can resolve head.sha. */
  last_commit?: PRCommit | null;
}

// ─── PR Review Threads (inline comments) ─────────────────

export interface PRThreadComment {
  id: number;
  author: string;
  author_avatar_url: string;
  body: string;
  created_at: string;
  updated_at: string;
  author_association: string;
}

export interface PRReviewThread {
  id: number;
  /** GraphQL node id for the review thread (used for resolve/unresolve). */
  node_id?: string | null;
  path: string;
  line: number | null;
  original_line: number | null;
  side: 'LEFT' | 'RIGHT';
  start_line: number | null;
  is_resolved: boolean;
  is_outdated: boolean;
  comments: PRThreadComment[];
}

// ─── PR Conversation (issue-level comments + reviews) ─────

export interface PRReactionSummary {
  total: number;
  plus1: number;
  minus1: number;
  laugh: number;
  hooray: number;
  confused: number;
  heart: number;
  rocket: number;
  eyes: number;
}

export interface PRIssueComment {
  id: number;
  author: string;
  author_avatar_url: string;
  author_association: string;
  body: string;
  created_at: string;
  updated_at: string;
  html_url: string;
  reactions: PRReactionSummary;
}

// ─── Issue timeline (comments + events, as GitHub's issue page shows them) ─────

export interface IssueTimelineActor {
  login: string;
  avatar_url: string;
}

/** An issue or pull request another timeline item points at. */
export interface IssueTimelineRef {
  kind: 'issue' | 'pr';
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  /** `owner/name` of the item's repository, lower-cased. */
  repo: string;
}

type IssueTimelineEventBase = { id: string; created_at: string; actor: IssueTimelineActor | null };

export type IssueTimelineEvent = IssueTimelineEventBase &
  (
    | { type: 'labeled' | 'unlabeled'; label: { name: string; color: string } }
    | { type: 'cross-referenced'; source: IssueTimelineRef; willClose: boolean }
    | {
        type: 'closed';
        stateReason: 'completed' | 'not_planned' | 'duplicate' | null;
        closer:
          | { kind: 'pr'; ref: IssueTimelineRef }
          | { kind: 'commit'; sha: string; url: string }
          | null;
      }
    | { type: 'reopened' }
    | { type: 'renamed'; from: string; to: string }
    | { type: 'assigned' | 'unassigned'; assignee: IssueTimelineActor | null }
    | { type: 'commit-referenced'; commit: { sha: string; url: string; message: string } }
  );

export type IssueTimelineItem = { type: 'comment'; comment: PRIssueComment } | IssueTimelineEvent;

/** A commit as a pull request timeline shows it. */
export interface PRTimelineCommitRef {
  sha: string;
  url: string;
}

/** Someone (or a team) asked to review a pull request. */
export interface PRTimelineReviewer {
  /** A user's login, or a team's name. */
  login: string;
  avatar_url: string;
  team: boolean;
}

/**
 * One event of a pull request's timeline: the issue events plus the ones only
 * a pull request has. Comments, reviews and review threads are not events:
 * the PR view loads them on their own (they can be edited, reacted to and
 * resolved) and places them among the events by time.
 */
export type PRTimelineEvent =
  | IssueTimelineEvent
  | (IssueTimelineEventBase &
      (
        | {
            type: 'committed';
            commit: PRTimelineCommitRef & { message: string };
            /** The git author's name, for a commit not linked to a GitHub user. */
            authorName: string | null;
          }
        | { type: 'merged'; commit: PRTimelineCommitRef | null; baseRef: string }
        | {
            type: 'head-force-pushed';
            before: PRTimelineCommitRef | null;
            after: PRTimelineCommitRef | null;
          }
        | {
            type: 'review-requested' | 'review-request-removed';
            reviewer: PRTimelineReviewer | null;
          }
        | { type: 'ready-for-review' | 'converted-to-draft' }
        | { type: 'head-ref-deleted'; ref: string }
      ));

export interface PRReview {
  id: number;
  author: string;
  author_avatar_url: string;
  body: string;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  submitted_at: string;
  html_url: string;
}

export interface PRConversation {
  comments: PRIssueComment[];
  reviews: PRReview[];
}

export type PRCommentKind = 'issue' | 'review';

export type PRReactionContent =
  | '+1'
  | '-1'
  | 'laugh'
  | 'confused'
  | 'heart'
  | 'hooray'
  | 'rocket'
  | 'eyes';

// ─── PR Files (changed files in a PR) ───────────────────

export interface PRFile {
  sha: string;
  filename: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  previous_filename?: string;
}

// ─── PR Commits ─────────────────────────────────────────

/** An author or co-author of a commit: the GitHub login, or the git name without one. */
export interface PRCommitAuthor {
  name: string;
  avatar_url: string;
}

/** A commit's checks, counted as GitHub does: `passed` leaves out skipped and neutral ones. */
export interface PRCommitChecks {
  state: 'passed' | 'failed' | 'running';
  passed: number;
  total: number;
}

export interface PRCommit {
  sha: string;
  message: string;
  author: {
    login: string;
    avatar_url: string;
  } | null;
  /** Raw git author name, used when the commit is not linked to a GitHub user. */
  author_name?: string | null;
  date: string;
  /** Every author, co-authors included. Only the PR's commit list has it. */
  authors?: PRCommitAuthor[];
  /** Null when the commit has no checks. Only the PR's commit list has it. */
  checks?: PRCommitChecks | null;
}

export interface CloneRepoRequest {
  cloneUrl: string;
  destinationPath: string;
  name?: string;
}

// ── GitHub Actions (the review pane's Actions tab) ──────────

/** A run, job or step lifecycle: GitHub's `waiting` / `requested` / `pending` count as `queued`. */
export type ActionStatus = 'queued' | 'in_progress' | 'completed';

/** One workflow run, as listed by `GET /repos/{owner}/{repo}/actions/runs`. */
export interface ActionRun {
  id: number;
  /** Workflow name (`CI`, `E2E`, …). */
  name: string;
  /** What GitHub shows as the run's title: the commit message or PR title. */
  display_title: string;
  run_number: number;
  run_attempt: number;
  /** Trigger: `push`, `pull_request`, `schedule`, `workflow_dispatch`, … */
  event: string;
  status: ActionStatus;
  conclusion: CICheckConclusion;
  head_branch: string | null;
  head_sha: string;
  html_url: string;
  actor: GitHubUserRef | null;
  /** The pull request a `pull_request` run belongs to (same-repository pull requests only). */
  pull_request_number: number | null;
  created_at: string;
  run_started_at: string | null;
  updated_at: string;
}

export interface ActionRunsPage {
  runs: ActionRun[];
  total_count: number;
  hasMore: boolean;
}

export interface ActionStep {
  number: number;
  name: string;
  status: ActionStatus;
  conclusion: CICheckConclusion;
  started_at: string | null;
  completed_at: string | null;
}

export interface ActionJob {
  id: number;
  name: string;
  status: ActionStatus;
  conclusion: CICheckConclusion;
  html_url: string | null;
  started_at: string | null;
  completed_at: string | null;
  steps: ActionStep[];
}

/**
 * The end of a job's log, up to its last `##[error]` line: where a failed job
 * says why. Timestamps are stripped; error lines are colored with ANSI red.
 */
export interface ActionJobLog {
  lines: string[];
  /** Earlier lines were cut. */
  truncated: boolean;
}

// ── GitHub merge queue (the workbench's Merge queue tool) ──────────

/** GitHub's `MergeQueueEntryState`, lower-cased. */
export type MergeQueueEntryState =
  | 'queued'
  | 'awaiting_checks'
  | 'mergeable'
  | 'unmergeable'
  | 'locked';

/** A commit's combined check state (GitHub's `StatusState`), lower-cased; null without checks. */
export type MergeQueueChecksState = 'success' | 'failure' | 'error' | 'pending' | 'expected' | null;

/** One check on the commit the queue tests for an entry. */
export interface MergeQueueCheck {
  name: string;
  /** `success`, `failure`, `pending`, … (check runs fold status and conclusion). */
  state: string;
  url: string | null;
}

/** One pull request in the merge queue. */
export interface MergeQueueEntry {
  /** 1 is next to merge. */
  position: number;
  state: MergeQueueEntryState;
  enqueuedAt: string;
  /** Seconds GitHub estimates until it merges; null when it has no estimate. */
  estimatedSecondsToMerge: number | null;
  /** Merged on its own, not batched with others. */
  solo: boolean;
  enqueuer: GitHubUserRef | null;
  pr: {
    number: number;
    title: string;
    url: string;
    author: GitHubUserRef | null;
    headRefName: string;
  };
  /** The commit the queue tests (the PR on top of the entries ahead of it). */
  headSha: string | null;
  checksState: MergeQueueChecksState;
  checks: MergeQueueCheck[];
}

export interface MergeQueueView {
  /** The branch whose queue this is. */
  branch: string;
  /** False when the branch does not use a merge queue. */
  enabled: boolean;
  url: string | null;
  entries: MergeQueueEntry[];
}
