// ─── Git Diffs ───────────────────────────────────────────

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'conflicted';

/**
 * Kind of entry tracked by git.
 * - 'file' (default): regular file.
 * - 'submodule': gitlink (mode 160000) or nested git repo — the entry represents a whole repository, not a file.
 */
export type FileDiffKind = 'file' | 'submodule';

/**
 * Aggregate changes inside a nested git repository (submodule / gitlink).
 * Populated for entries with `kind: 'submodule'` so the UI can show what
 * changed *inside* the nested repo without loading its full file list.
 */
export interface NestedDirtyStats {
  /** Count of dirty files inside the nested repo (modified + staged + untracked). */
  dirtyFileCount: number;
  linesAdded: number;
  linesDeleted: number;
  /** Whether the submodule's HEAD commit moved (gitlink pointer changed). */
  pointerMoved?: boolean;
}

export interface FileDiff {
  path: string;
  status: FileStatus;
  diff: string;
  staged: boolean;
  kind?: FileDiffKind;
  nestedDirty?: NestedDirtyStats;
}

/** Lightweight file metadata without diff content (for summary endpoint). */
export interface FileDiffSummary {
  path: string;
  status: FileStatus;
  staged: boolean;
  additions?: number;
  deletions?: number;
  kind?: FileDiffKind;
  nestedDirty?: NestedDirtyStats;
}

export interface DiffSummaryResponse {
  files: FileDiffSummary[];
  total: number;
  truncated: boolean;
}

// ─── Git Sync Status ────────────────────────────────────

export type GitSyncState = 'dirty' | 'unpushed' | 'pushed' | 'merged' | 'clean';

/** Lines added and deleted. */
export interface GitLineCounts {
  linesAdded: number;
  linesDeleted: number;
}

export interface GitStatusInfo {
  threadId: string;
  branchKey: string;
  state: GitSyncState;
  dirtyFileCount: number;
  unpushedCommitCount: number;
  unpulledCommitCount: number;
  hasRemoteBranch: boolean;
  isMergedIntoBase: boolean;
  /** `uncommitted` when it is present, else `againstBase`. */
  linesAdded: number;
  linesDeleted: number;
  /**
   * What is not committed in the thread's folder. Absent when the thread's
   * branch is not checked out in it.
   */
  uncommitted?: GitLineCounts;
  /** The branch's committed lines against its base. Absent without a base. */
  againstBase?: GitLineCounts;
  /** PR number if the branch has an open/merged PR on GitHub */
  prNumber?: number;
  /** PR URL on GitHub */
  prUrl?: string;
  /** PR state: OPEN, MERGED, or CLOSED */
  prState?: 'OPEN' | 'MERGED' | 'CLOSED';
  /**
   * The runner does not know now whether the branch has a pull request, so the
   * `pr*` fields are absent: a view keeps the pull request it shows. Without
   * this, absent fields mean that there is none.
   */
  prUnknown?: boolean;
  /**
   * The thread's worktree checkout no longer exists (missing-worktree-state):
   * the counts are zero and mean nothing; the thread view asks its worktree state.
   */
  worktreeMissing?: boolean;
}

/** What may have changed in a checkout: its uncommitted files, or its branch and commits. */
export type GitCheckoutFact = 'files' | 'commits';

/** A folder a notice is about, by its key (`@funny/shared/git-checkout`). */
export interface GitCheckoutChange {
  key: string;
  changed: GitCheckoutFact[];
}

export interface WSGitStatusData {
  statuses: GitStatusInfo[];
  /**
   * The folders that were read. Every view of them is out of date, also those of
   * other threads there. Absent for a sharee, whose client does not know
   * the owner's folders.
   */
  checkouts?: GitCheckoutChange[];
  /**
   * True when only PR metadata changed (background PR lookup). The working
   * tree is untouched, so clients must not refetch the diff.
   */
  prOnly?: boolean;
}

/**
 * Emitted when a background `git fetch` lands and the remote-tracking refs may
 * have advanced (so `unpulledCommitCount` could have changed). Carries no
 * computed status — it's a hint for the client to re-fetch git status through
 * the normal (now cache-fresh) path, picking up any incoming commits without a
 * second manual refresh.
 */
export interface WSGitRefsUpdatedData {
  projectId: string;
  /**
   * Set when a background recompute (not a fetch) found newer data than a
   * stale value already served: only these views need a refetch. Absent means
   * the remote-tracking refs moved, so every git status view refetches.
   */
  changed?: GitRefsUpdatedChange[];
  /**
   * With `status` or `diff`: the folders concerned, the only ones to read again.
   * Absent when any of the repository's may be (its refs moved), when `branches`
   * names them, and for a sharee.
   */
  checkouts?: GitCheckoutChange[];
  /**
   * With `uncommitted-stats`: the branches whose stats changed, the only ones
   * to ask for again.
   */
  branches?: string[];
  /**
   * With `history` about a project: the local branches that were created, moved
   * or deleted, so only the threads on them or based on them need their status
   * read again (none when empty: a new tag). Absent when any thread may be
   * affected: a remote-tracking ref moved (it changes the unpushed count of
   * every pushed branch), the stash moved (with the files of some checkout), a
   * tag was moved or deleted, the project checkout changed branch, or the
   * runner had no earlier ref list to compare with.
   */
  movedBranches?: string[];
  /**
   * With `movedBranches`: the folder names of the linked worktrees whose
   * checked-out branch moved or is another one. A worktree can be on another
   * branch than its thread's (`git switch`), which `movedBranches` cannot tell.
   */
  movedWorktrees?: string[];
}

/** A view whose server-side cached value went stale and was recomputed. */
export type GitRefsUpdatedChange = 'status' | 'diff' | 'branches' | 'history' | 'uncommitted-stats';

// ─── Merge Agent ─────────────────────────────────────────

export interface MergeProgress {
  branch: string;
  status: 'merging' | 'conflict' | 'resolved' | 'done' | 'failed';
  message?: string;
}

// ─── Git Workflow (server-side orchestration) ────────────

export type GitWorkflowAction =
  | 'commit'
  | 'amend'
  | 'commit-push'
  | 'commit-pr'
  | 'commit-merge'
  | 'push'
  | 'merge'
  | 'create-pr';

export interface GitWorkflowRequest {
  action: GitWorkflowAction;
  message?: string;
  filesToStage?: string[];
  filesToUnstage?: string[];
  amend?: boolean;
  noVerify?: boolean;
  prTitle?: string;
  prBody?: string;
  targetBranch?: string;
  cleanup?: boolean;
}

export interface GitWorkflowProgressStep {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string;
  url?: string;
  subItems?: {
    label: string;
    status: 'pending' | 'running' | 'completed' | 'failed';
    error?: string;
  }[];
}

export interface WSGitWorkflowProgressData {
  workflowId: string;
  status: 'started' | 'step_update' | 'completed' | 'failed';
  title: string;
  action: GitWorkflowAction;
  steps: GitWorkflowProgressStep[];
}
