import type { DiffSummaryResponse, FileDiff, GitStatusInfo } from '@funny/shared';

import { request, type PullStrategy } from './_core';

/** A flat commit log entry as returned by the `/log` endpoints. */
interface GitLogEntryDTO {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  authoredAt: number;
  message: string;
  body: string;
}

/** How a graph ref relates to the repo (mirrors core's `GraphRefKind`). */

/**
 * Which branches the commit graph walks: every branch except those whose PR is
 * merged (their squash-merged lanes never join the base branch), every branch,
 * or only the current one.
 */
export type GraphBranchScope = 'unmerged' | 'all' | 'current';

/**
 * Which refs the graph walks besides the branch scope: the local branches, the
 * remote-tracking ones, or both, and of which remotes (none named: every remote).
 */
export interface GraphRefFilter {
  side: 'both' | 'local' | 'remote';
  remotes: string[];
}

export const DEFAULT_GRAPH_REF_FILTER: GraphRefFilter = { side: 'both', remotes: [] };

/**
 * One branch shown as the trunk of the graph: its commits and the branches
 * merged into it, without the default branch's history, plus (with
 * `includePending`) the branches forked from it that have not come back yet.
 * Replaces the branch scope while set.
 */
export interface GraphFocusQuery {
  branch: string;
  includePending: boolean;
}

/** What the server resolved a focus to: the tip pinned to the first lane. */
export interface GraphFocusInfo {
  tip: string;
  ref: string;
  baseRef: string | null;
}

function graphScopeQuery(
  scope: GraphBranchScope,
  focus: GraphFocusQuery | null,
  refs: GraphRefFilter = DEFAULT_GRAPH_REF_FILTER,
): string {
  if (focus) {
    const pending = focus.includePending ? '&focusPending=true' : '';
    return `&focus=${encodeURIComponent(focus.branch)}${pending}`;
  }
  if (scope === 'current') return '&all=false';
  const base = scope === 'unmerged' ? '&all=true&hideMerged=true' : '&all=true';
  return base + graphRefsQuery(refs);
}

/** The `refs` / `remotes` query of a ref filter; nothing for the default (every ref). */
function graphRefsQuery(refs: GraphRefFilter): string {
  const side = refs.side === 'both' ? '' : `&refs=${refs.side}`;
  const remotes =
    refs.side !== 'local' && refs.remotes.length > 0
      ? `&remotes=${encodeURIComponent(refs.remotes.join(','))}`
      : '';
  return side + remotes;
}

/** An author of the commits the graph walks (`/graph-authors` endpoints). */
export interface GraphAuthorDTO {
  name: string;
  email: string;
  commits: number;
}

interface GraphLogResponse extends LogResponse<GitGraphLogEntryDTO> {
  focus?: GraphFocusInfo | null;
  /** The repository's remotes (`git remote`), for the remote filter. */
  remotes?: string[];
  /** First page only: the runner tells us when a ref moves. Absent from an older runner. */
  followed?: boolean;
}

export type GraphRefKind = 'local' | 'remote' | 'tag';

/** A branch/tag decoration on a commit, classified local/remote/tag server-side. */
export interface GraphRefDTO {
  name: string;
  kind: GraphRefKind;
  pullRequest?: {
    number: number;
    url: string;
    state: 'OPEN' | 'MERGED' | 'CLOSED';
  };
}

/** A commit log entry enriched with branch-graph topology (`/graph-log` endpoints). */
interface GitGraphLogEntryDTO extends GitLogEntryDTO {
  committer: string;
  committerEmail: string;
  committedAt: string;
  parentHashes: string[];
  refs: GraphRefDTO[];
  headBranch: string | null;
  /** A commit of the hidden base that a focused branch starts from. */
  boundary?: boolean;
  /** Set when GitHub made this commit by squash-merging a pull request. */
  squash?: {
    pullRequest: number;
    /** The subject without its `(#N)` suffix. */
    title: string;
    /** Subjects of the squashed commits; empty for a one-commit pull request. */
    commits: string[];
  };
}

export interface GitRebaseReflogStepDTO {
  hash: string;
  shortHash: string;
  selector: string;
  timestamp: string | null;
  action: 'start' | 'finish' | 'pick' | 'continue' | 'abort' | 'other';
  message: string;
  subject: string;
}

export interface GitRebaseCommitPairDTO {
  originalHash: string;
  originalShortHash: string;
  rebasedHash: string;
  rebasedShortHash: string;
  subject: string;
}

export interface GitRebaseReflogEventDTO {
  id: string;
  kind: 'rebase';
  label: string;
  branch: string | null;
  onto: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  startHash: string | null;
  startShortHash: string | null;
  finishHash: string | null;
  finishShortHash: string | null;
  completed: boolean;
  steps: GitRebaseReflogStepDTO[];
  commitHashes: string[];
  commitPairs: GitRebaseCommitPairDTO[];
}

/** What is not committed yet in the checkout where a branch is checked out. */
export interface BranchUncommittedStatsDTO {
  branch: string;
  /** The checkout's folder on the runner (the main checkout or a linked worktree). */
  worktreePath: string;
  /** The checkout the graph is showing. */
  isCurrent: boolean;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/** What a branch changes against the default branch, like its pull request. */
export interface BranchDiffStatsDTO {
  /** The commit the branch points at. */
  tip: string;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

/** Shared envelope for every (flat or graph) log endpoint. */
interface LogResponse<E extends GitLogEntryDTO> {
  entries: E[];
  hasMore: boolean;
  unpushedHashes: string[];
  unpulledHashes?: string[];
}

export const gitApi = {
  // Thread-scoped git
  /** Start, renew or end this viewer's lease on the thread's checkout. */
  followCheckout: (threadId: string, viewerId: string, open: boolean) =>
    request<{ followed: boolean; files: boolean }>(`/git/${threadId}/follow`, {
      method: 'POST',
      body: JSON.stringify({ viewerId, open }),
    }),
  getDiff: (threadId: string) => request<FileDiff[]>(`/git/${threadId}/diff`),
  getDiffSummary: (
    threadId: string,
    excludePatterns?: string[],
    maxFiles?: number,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    if (excludePatterns?.length) params.set('exclude', excludePatterns.join(','));
    if (maxFiles) params.set('maxFiles', String(maxFiles));
    const qs = params.toString();
    return request<import('@funny/shared').DiffSummaryResponse>(
      `/git/${threadId}/diff/summary${qs ? `?${qs}` : ''}`,
      { signal },
    );
  },
  getFileDiff: (
    threadId: string,
    filePath: string,
    staged: boolean,
    signal?: AbortSignal,
    context?: 'full',
  ) =>
    request<{ diff: string }>(
      `/git/${threadId}/diff/file?path=${encodeURIComponent(filePath)}&staged=${staged}${context ? `&context=${context}` : ''}`,
      { signal },
    ),
  getSubmoduleDiffSummary: (threadId: string, submodulePath: string, signal?: AbortSignal) =>
    request<import('@funny/shared').DiffSummaryResponse>(
      `/git/${threadId}/diff/submodule?path=${encodeURIComponent(submodulePath)}`,
      { signal },
    ),
  getSubmoduleFileDiff: (
    threadId: string,
    submodulePath: string,
    filePath: string,
    staged: boolean,
    signal?: AbortSignal,
    context?: 'full',
  ) =>
    request<{ diff: string }>(
      `/git/${threadId}/diff/submodule/file?submodule=${encodeURIComponent(submodulePath)}&path=${encodeURIComponent(filePath)}&staged=${staged}${context ? `&context=${context}` : ''}`,
      { signal },
    ),
  stageFiles: (threadId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/${threadId}/stage`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  unstageFiles: (threadId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/${threadId}/unstage`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  stagePatch: (threadId: string, patch: string) =>
    request<{ ok: boolean }>(`/git/${threadId}/stage-patch`, {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),
  unstagePatch: (threadId: string, patch: string) =>
    request<{ ok: boolean }>(`/git/${threadId}/unstage-patch`, {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),
  revertFiles: (threadId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/${threadId}/revert`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  resolveConflict: (
    threadId: string,
    filePath: string,
    blockIndex: number,
    resolution: 'ours' | 'theirs' | 'both',
  ) =>
    request<{ ok: boolean; remainingConflicts: number }>(`/git/${threadId}/conflict/resolve`, {
      method: 'POST',
      body: JSON.stringify({ filePath, blockIndex, resolution }),
    }),
  commit: (threadId: string, message: string, amend?: boolean, noVerify?: boolean) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message, amend, noVerify }),
    }),
  runHookCommand: (threadId: string, hookIndex: number) =>
    request<{ success: boolean; output: string }>(`/git/${threadId}/run-hook-command`, {
      method: 'POST',
      body: JSON.stringify({ hookIndex }),
    }),
  push: (threadId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/push`, {
      method: 'POST',
    }),
  createPR: (threadId: string, title: string, body: string) =>
    request<{ ok: boolean; url?: string }>(`/git/${threadId}/pr`, {
      method: 'POST',
      body: JSON.stringify({ title, body }),
    }),
  merge: (threadId: string, opts?: { targetBranch?: string; push?: boolean; cleanup?: boolean }) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/merge`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  generateCommitMessage: (threadId: string, includeUnstaged?: boolean, signal?: AbortSignal) =>
    request<{ title: string; body: string }>(`/git/${threadId}/generate-commit-message`, {
      method: 'POST',
      body: JSON.stringify({ includeUnstaged: includeUnstaged ?? false }),
      signal,
    }),
  addToGitignore: (threadId: string, pattern: string) =>
    request<{ ok: boolean }>(`/git/${threadId}/gitignore`, {
      method: 'POST',
      body: JSON.stringify({ pattern }),
    }),
  addPatternsToGitignore: (threadId: string, patterns: string[]) =>
    request<{ ok: boolean }>(`/git/${threadId}/gitignore`, {
      method: 'POST',
      body: JSON.stringify({ patterns }),
    }),
  getGitStatuses: (projectId: string, signal?: AbortSignal, threadIds?: string[]) =>
    request<{ statuses: GitStatusInfo[] }>(
      `/git/status?projectId=${projectId}${
        threadIds?.length ? `&threadIds=${threadIds.map(encodeURIComponent).join(',')}` : ''
      }`,
      { signal },
    ),
  getGitStatus: (threadId: string, signal?: AbortSignal) =>
    request<GitStatusInfo>(`/git/${threadId}/status`, { signal }),
  getGitLog: (threadId: string, limit = 50, all = false, skip = 0, signal?: AbortSignal) =>
    request<LogResponse<GitLogEntryDTO>>(
      `/git/${threadId}/log?limit=${limit}${all ? '&all=true' : ''}${skip > 0 ? `&skip=${skip}` : ''}`,
      { signal },
    ),
  getGitGraphLog: (
    threadId: string,
    limit = 50,
    scope: GraphBranchScope = 'all',
    skip = 0,
    signal?: AbortSignal,
    focus: GraphFocusQuery | null = null,
    refs: GraphRefFilter = DEFAULT_GRAPH_REF_FILTER,
  ) =>
    request<GraphLogResponse>(
      `/git/${threadId}/graph-log?limit=${limit}${graphScopeQuery(scope, focus, refs)}${skip > 0 ? `&skip=${skip}` : ''}`,
      { signal },
    ),
  /** Every author of the commits the graph walks for `scope` / `focus`, in one request. */
  getGitGraphAuthors: (
    threadId: string,
    scope: GraphBranchScope,
    focus: GraphFocusQuery | null,
    signal?: AbortSignal,
    refs: GraphRefFilter = DEFAULT_GRAPH_REF_FILTER,
  ) =>
    request<{ authors: GraphAuthorDTO[] }>(
      `/git/${threadId}/graph-authors?${graphScopeQuery(scope, focus, refs).slice(1)}`,
      { signal },
    ),
  /** What each branch tip changes against the default branch (at most 100 tips). */
  getBranchDiffStats: (threadId: string, tips: readonly string[], signal?: AbortSignal) =>
    request<{ stats: BranchDiffStatsDTO[] }>(
      `/git/${threadId}/branch-diff-stats?tips=${tips.join(',')}`,
      { signal },
    ),
  /** The uncommitted lines of each checked-out branch. */
  getBranchUncommittedStats: (threadId: string, signal?: AbortSignal) =>
    request<{ stats: BranchUncommittedStatsDTO[] }>(`/git/${threadId}/branch-uncommitted-stats`, {
      signal,
    }),
  getBranchUncommittedFiles: (threadId: string, branch: string, signal?: AbortSignal) =>
    request<DiffSummaryResponse>(
      `/git/${threadId}/branch-uncommitted/files?branch=${encodeURIComponent(branch)}`,
      { signal },
    ),
  getBranchUncommittedFileDiff: (
    threadId: string,
    branch: string,
    filePath: string,
    staged = false,
    signal?: AbortSignal,
  ) =>
    request<{ diff: string }>(
      `/git/${threadId}/branch-uncommitted/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(filePath)}&staged=${staged}`,
      { signal },
    ),
  getReflogEvents: (threadId: string, signal?: AbortSignal) =>
    request<{ events: GitRebaseReflogEventDTO[] }>(`/git/${threadId}/reflog-events`, { signal }),
  getCommitFiles: (threadId: string, hash: string) =>
    request<{
      files: Array<{
        path: string;
        status: string;
        additions: number;
        deletions: number;
      }>;
    }>(`/git/${threadId}/commit/${hash}/files`),
  getCommitFileDiff: (threadId: string, hash: string, filePath: string) =>
    request<{ diff: string }>(
      `/git/${threadId}/commit/${hash}/diff?path=${encodeURIComponent(filePath)}`,
    ),
  getCommitBody: (threadId: string, hash: string) =>
    request<{ body: string }>(`/git/${threadId}/commit/${hash}/body`),
  pull: (threadId: string, strategy: PullStrategy = 'ff-only') =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/pull`, {
      method: 'POST',
      body: JSON.stringify({ strategy }),
    }),
  fetchOrigin: (threadId: string) =>
    request<{ ok: boolean }>(`/git/${threadId}/fetch`, { method: 'POST' }),
  stash: (threadId: string, files?: string[]) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/stash`, {
      method: 'POST',
      body: files?.length ? JSON.stringify({ files }) : undefined,
    }),
  stashPop: (threadId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/stash/pop`, {
      method: 'POST',
    }),
  stashList: (threadId: string, signal?: AbortSignal) =>
    request<{
      entries: Array<{ index: string; message: string; createdAt: number }>;
    }>(`/git/${threadId}/stash/list`, { signal }),
  stashShow: (threadId: string, stashIndex: string) =>
    request<{
      files: Array<{ path: string; additions: number; deletions: number }>;
    }>(`/git/${threadId}/stash/show/${stashIndex}`),
  stashFileDiff: (threadId: string, stashIndex: string, filePath: string) =>
    request<{ diff: string }>(
      `/git/${threadId}/stash/${stashIndex}/diff?path=${encodeURIComponent(filePath)}`,
    ),
  stashDrop: (threadId: string, stashIndex: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/stash/drop/${stashIndex}`, {
      method: 'POST',
    }),
  /** Put an activity's undo snapshot back in the thread's worktree (track-user-and-scheduled-actions). */
  restoreSnapshot: (threadId: string, activityId: string) =>
    request<{ ok: boolean; snapshot: string }>(
      `/git/${threadId}/undo/${encodeURIComponent(activityId)}`,
      { method: 'POST' },
    ),
  /** Put an activity's undo snapshot back in the project checkout. */
  projectRestoreSnapshot: (projectId: string, activityId: string) =>
    request<{ ok: boolean; snapshot: string }>(
      `/git/project/${projectId}/undo/${encodeURIComponent(activityId)}`,
      { method: 'POST' },
    ),
  resetSoft: (threadId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/reset-soft`, {
      method: 'POST',
    }),
  checkoutCommit: (threadId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/checkout-commit`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  revertCommit: (threadId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/revert-commit`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  resetHard: (threadId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/reset-hard`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  cherryPick: (threadId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/cherry-pick`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  createBranch: (threadId: string, name: string, startPoint: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/create-branch`, {
      method: 'POST',
      body: JSON.stringify({ name, startPoint }),
    }),
  pushBranch: (threadId: string, branch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/push-branch`, {
      method: 'POST',
      body: JSON.stringify({ branch }),
    }),
  mergeCurrentBranchInto: (threadId: string, targetBranch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/merge-current-into`, {
      method: 'POST',
      body: JSON.stringify({ targetBranch }),
    }),
  rebaseCurrentBranchOnto: (threadId: string, targetBranch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/${threadId}/rebase-current-onto`, {
      method: 'POST',
      body: JSON.stringify({ targetBranch }),
    }),

  // Project-scoped git (no thread — operates on the project's main directory)
  projectGitStatus: (projectId: string, signal?: AbortSignal) =>
    request<Omit<import('@funny/shared').GitStatusInfo, 'threadId'>>(
      `/git/project/${projectId}/status`,
      { signal },
    ),
  projectDiffSummary: (
    projectId: string,
    excludePatterns?: string[],
    maxFiles?: number,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams();
    if (excludePatterns?.length) params.set('exclude', excludePatterns.join(','));
    if (maxFiles) params.set('maxFiles', String(maxFiles));
    const qs = params.toString();
    return request<import('@funny/shared').DiffSummaryResponse>(
      `/git/project/${projectId}/diff/summary${qs ? `?${qs}` : ''}`,
      { signal },
    );
  },
  projectFileDiff: (
    projectId: string,
    filePath: string,
    staged: boolean,
    signal?: AbortSignal,
    context?: 'full',
  ) =>
    request<{ diff: string }>(
      `/git/project/${projectId}/diff/file?path=${encodeURIComponent(filePath)}&staged=${staged}${context ? `&context=${context}` : ''}`,
      { signal },
    ),
  projectSubmoduleDiffSummary: (projectId: string, submodulePath: string, signal?: AbortSignal) =>
    request<import('@funny/shared').DiffSummaryResponse>(
      `/git/project/${projectId}/diff/submodule?path=${encodeURIComponent(submodulePath)}`,
      { signal },
    ),
  projectSubmoduleFileDiff: (
    projectId: string,
    submodulePath: string,
    filePath: string,
    staged: boolean,
    signal?: AbortSignal,
    context?: 'full',
  ) =>
    request<{ diff: string }>(
      `/git/project/${projectId}/diff/submodule/file?submodule=${encodeURIComponent(submodulePath)}&path=${encodeURIComponent(filePath)}&staged=${staged}${context ? `&context=${context}` : ''}`,
      { signal },
    ),
  projectStageFiles: (projectId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/stage`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  projectUnstageFiles: (projectId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/unstage`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  projectStagePatch: (projectId: string, patch: string) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/stage-patch`, {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),
  projectUnstagePatch: (projectId: string, patch: string) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/unstage-patch`, {
      method: 'POST',
      body: JSON.stringify({ patch }),
    }),
  projectRevertFiles: (projectId: string, paths: string[]) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/revert`, {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  projectResolveConflict: (
    projectId: string,
    filePath: string,
    blockIndex: number,
    resolution: 'ours' | 'theirs' | 'both',
  ) =>
    request<{ ok: boolean; remainingConflicts: number }>(
      `/git/project/${projectId}/conflict/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ filePath, blockIndex, resolution }),
      },
    ),
  projectCommit: (projectId: string, message: string, amend?: boolean, noVerify?: boolean) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ message, amend, noVerify }),
    }),
  projectRunHookCommand: (projectId: string, hookIndex: number) =>
    request<{ success: boolean; output: string }>(`/git/project/${projectId}/run-hook-command`, {
      method: 'POST',
      body: JSON.stringify({ hookIndex }),
    }),
  projectGetRemoteUrl: (projectId: string, signal?: AbortSignal) =>
    request<{ remoteUrl: string | null }>(`/git/project/${projectId}/remote-url`, { signal }),
  projectSetRemoteUrl: (projectId: string, url: string) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/remote`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  projectGetGhOrgs: (projectId: string, signal?: AbortSignal) =>
    request<{ orgs: string[] }>(`/git/project/${projectId}/gh-orgs`, {
      signal,
    }),
  projectPublish: (
    projectId: string,
    params: {
      name: string;
      description?: string;
      org?: string;
      private: boolean;
    },
  ) =>
    request<{ ok: boolean; repoUrl: string }>(`/git/project/${projectId}/publish`, {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  projectPush: (projectId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/push`, { method: 'POST' }),
  projectPull: (projectId: string, strategy: PullStrategy = 'ff-only') =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/pull`, {
      method: 'POST',
      body: JSON.stringify({ strategy }),
    }),
  projectFetchOrigin: (projectId: string) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/fetch`, {
      method: 'POST',
    }),
  projectStash: (projectId: string, files?: string[]) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/stash`, {
      method: 'POST',
      body: files?.length ? JSON.stringify({ files }) : undefined,
    }),
  projectStashPop: (projectId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/stash/pop`, {
      method: 'POST',
    }),
  projectStashList: (projectId: string, signal?: AbortSignal) =>
    request<{
      entries: Array<{ index: string; message: string; createdAt: number }>;
    }>(`/git/project/${projectId}/stash/list`, { signal }),
  projectStashShow: (projectId: string, stashIndex: string) =>
    request<{
      files: Array<{ path: string; additions: number; deletions: number }>;
    }>(`/git/project/${projectId}/stash/show/${stashIndex}`),
  projectStashFileDiff: (projectId: string, stashIndex: string, filePath: string) =>
    request<{ diff: string }>(
      `/git/project/${projectId}/stash/${stashIndex}/diff?path=${encodeURIComponent(filePath)}`,
    ),
  projectStashDrop: (projectId: string, stashIndex: string) =>
    request<{ ok: boolean; output?: string }>(
      `/git/project/${projectId}/stash/drop/${stashIndex}`,
      { method: 'POST' },
    ),
  projectResetSoft: (projectId: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/reset-soft`, {
      method: 'POST',
    }),
  projectCheckoutCommit: (projectId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/checkout-commit`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  projectRevertCommit: (projectId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/revert-commit`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  projectResetHard: (projectId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/reset-hard`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  projectCherryPick: (projectId: string, hash: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/cherry-pick`, {
      method: 'POST',
      body: JSON.stringify({ hash }),
    }),
  projectCreateBranch: (projectId: string, name: string, startPoint: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/create-branch`, {
      method: 'POST',
      body: JSON.stringify({ name, startPoint }),
    }),
  projectPushBranch: (projectId: string, branch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/push-branch`, {
      method: 'POST',
      body: JSON.stringify({ branch }),
    }),
  projectMergeCurrentBranchInto: (projectId: string, targetBranch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/merge-current-into`, {
      method: 'POST',
      body: JSON.stringify({ targetBranch }),
    }),
  projectRebaseCurrentBranchOnto: (projectId: string, targetBranch: string) =>
    request<{ ok: boolean; output?: string }>(`/git/project/${projectId}/rebase-current-onto`, {
      method: 'POST',
      body: JSON.stringify({ targetBranch }),
    }),
  projectGitLog: (projectId: string, limit = 50, skip = 0, signal?: AbortSignal) =>
    request<LogResponse<GitLogEntryDTO>>(
      `/git/project/${projectId}/log?limit=${limit}${skip > 0 ? `&skip=${skip}` : ''}`,
      { signal },
    ),
  projectGitGraphLog: (
    projectId: string,
    limit = 50,
    scope: GraphBranchScope = 'all',
    skip = 0,
    signal?: AbortSignal,
    focus: GraphFocusQuery | null = null,
    refs: GraphRefFilter = DEFAULT_GRAPH_REF_FILTER,
  ) =>
    request<GraphLogResponse>(
      `/git/project/${projectId}/graph-log?limit=${limit}${graphScopeQuery(scope, focus, refs)}${skip > 0 ? `&skip=${skip}` : ''}`,
      { signal },
    ),
  projectGitGraphAuthors: (
    projectId: string,
    scope: GraphBranchScope,
    focus: GraphFocusQuery | null,
    signal?: AbortSignal,
    refs: GraphRefFilter = DEFAULT_GRAPH_REF_FILTER,
  ) =>
    request<{ authors: GraphAuthorDTO[] }>(
      `/git/project/${projectId}/graph-authors?${graphScopeQuery(scope, focus, refs).slice(1)}`,
      { signal },
    ),
  projectBranchDiffStats: (projectId: string, tips: readonly string[], signal?: AbortSignal) =>
    request<{ stats: BranchDiffStatsDTO[] }>(
      `/git/project/${projectId}/branch-diff-stats?tips=${tips.join(',')}`,
      { signal },
    ),
  projectBranchUncommittedStats: (projectId: string, signal?: AbortSignal) =>
    request<{ stats: BranchUncommittedStatsDTO[] }>(
      `/git/project/${projectId}/branch-uncommitted-stats`,
      { signal },
    ),
  projectBranchUncommittedFiles: (projectId: string, branch: string, signal?: AbortSignal) =>
    request<DiffSummaryResponse>(
      `/git/project/${projectId}/branch-uncommitted/files?branch=${encodeURIComponent(branch)}`,
      { signal },
    ),
  projectBranchUncommittedFileDiff: (
    projectId: string,
    branch: string,
    filePath: string,
    staged = false,
    signal?: AbortSignal,
  ) =>
    request<{ diff: string }>(
      `/git/project/${projectId}/branch-uncommitted/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(filePath)}&staged=${staged}`,
      { signal },
    ),
  projectReflogEvents: (projectId: string, signal?: AbortSignal) =>
    request<{ events: GitRebaseReflogEventDTO[] }>(`/git/project/${projectId}/reflog-events`, {
      signal,
    }),
  projectCommitFiles: (projectId: string, hash: string) =>
    request<{
      files: Array<{
        path: string;
        status: string;
        additions: number;
        deletions: number;
      }>;
    }>(`/git/project/${projectId}/commit/${hash}/files`),
  projectCommitFileDiff: (projectId: string, hash: string, filePath: string) =>
    request<{ diff: string }>(
      `/git/project/${projectId}/commit/${hash}/diff?path=${encodeURIComponent(filePath)}`,
    ),
  projectCommitBody: (projectId: string, hash: string) =>
    request<{ body: string }>(`/git/project/${projectId}/commit/${hash}/body`),
  projectGenerateCommitMessage: (
    projectId: string,
    includeUnstaged?: boolean,
    signal?: AbortSignal,
  ) =>
    request<{ title: string; body: string }>(`/git/project/${projectId}/generate-commit-message`, {
      method: 'POST',
      body: JSON.stringify({ includeUnstaged: includeUnstaged ?? false }),
      signal,
    }),
  projectAddToGitignore: (projectId: string, pattern: string) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/gitignore`, {
      method: 'POST',
      body: JSON.stringify({ pattern }),
    }),
  projectAddPatternsToGitignore: (projectId: string, patterns: string[]) =>
    request<{ ok: boolean }>(`/git/project/${projectId}/gitignore`, {
      method: 'POST',
      body: JSON.stringify({ patterns }),
    }),

  // Git Workflow (server-side orchestration)
  startWorkflow: (threadId: string, params: import('@funny/shared').GitWorkflowRequest) =>
    request<{ workflowId: string }>(`/git/${threadId}/workflow`, {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  projectStartWorkflow: (projectId: string, params: import('@funny/shared').GitWorkflowRequest) =>
    request<{ workflowId: string }>(`/git/project/${projectId}/workflow`, {
      method: 'POST',
      body: JSON.stringify(params),
    }),
};
