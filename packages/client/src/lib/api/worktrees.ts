import { request } from './_core';

/** What deleting one branch would do (`GET /worktrees/branch`). */
export interface BranchRemovalFactsDTO {
  branch: string;
  exists: boolean;
  defaultBranch: string | null;
  /** Commits neither the local nor origin's default branch has. */
  unmergedCommits: number;
  /** The checkout the branch is checked out in, if any. */
  checkedOutAt: string | null;
  hasRemote: boolean;
}

export const worktreesApi = {
  listWorktrees: (projectId: string) =>
    request<
      Array<{
        path: string;
        /** Absent for a worktree with a detached HEAD. */
        branch?: string;
        commit: string;
        isMain: boolean;
        lastActivityMs?: number;
        /** When a linked worktree was created; absent for the main checkout. */
        createdAtMs?: number;
      }>
    >(`/worktrees?projectId=${projectId}`),
  previewWorktree: (projectId: string, branchName: string) =>
    request<{
      sanitizedBranchDir: string;
      branchName: string;
      worktreePath: string;
      alreadyExists: boolean;
    }>(
      `/worktrees/preview?projectId=${encodeURIComponent(projectId)}&branchName=${encodeURIComponent(branchName)}`,
    ),
  worktreeStatus: (projectId: string, worktreePath: string) =>
    request<{ unpushedCommitCount: number; dirtyFileCount: number; hasRemoteBranch: boolean }>(
      `/worktrees/status?projectId=${encodeURIComponent(projectId)}&worktreePath=${encodeURIComponent(worktreePath)}`,
    ),
  createWorktree: (data: { projectId: string; branchName: string; baseBranch?: string }) =>
    request<{ path: string; branch: string }>('/worktrees', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  /** What deleting a branch would do: the default branch, commits only it has, its checkout. */
  branchRemovalFacts: (projectId: string, branch: string) =>
    request<BranchRemovalFactsDTO>(
      `/worktrees/branch?projectId=${encodeURIComponent(projectId)}&branch=${encodeURIComponent(branch)}`,
    ),
  /** Deletes a branch locally or on origin; an unmerged local one needs the confirmed count. */
  deleteBranch: (
    projectId: string,
    branch: string,
    where: 'local' | 'origin',
    confirmedUnmergedCommits?: number,
  ) =>
    request<{ ok: boolean }>('/worktrees/delete-branch', {
      method: 'POST',
      body: JSON.stringify({ projectId, branch, where, confirmedUnmergedCommits }),
    }),
  removeWorktree: (
    projectId: string,
    worktreePath: string,
    options?: { branchName?: string; deleteBranch?: boolean },
  ) =>
    request<{ ok: boolean }>('/worktrees', {
      method: 'DELETE',
      body: JSON.stringify({
        projectId,
        worktreePath,
        branchName: options?.branchName,
        deleteBranch: options?.deleteBranch,
      }),
    }),
};
