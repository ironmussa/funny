import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { Hono } from 'hono';
import { ok, err, errAsync, okAsync } from 'neverthrow';

const {
  mockListWorktrees,
  mockCreateWorktree,
  mockRemoveWorktree,
  mockGetStatusSummary,
  mockCheckWorktreePathInProject,
  mockInvalidateSearch,
  mockWorktreeUnsavedWork,
  mockBranchRemovalFacts,
} = (() => ({
  mockBranchRemovalFacts: vi.fn(),
  mockWorktreeUnsavedWork: vi.fn(),
  mockListWorktrees: vi.fn(),
  mockCreateWorktree: vi.fn(),
  mockRemoveWorktree: vi.fn(),
  mockGetStatusSummary: vi.fn(),
  mockCheckWorktreePathInProject: vi.fn(),
  mockInvalidateSearch: vi.fn(),
}))();

mock.module('@funny/core/git', () => ({
  listWorktrees: mockListWorktrees,
  createWorktree: mockCreateWorktree,
  removeWorktree: mockRemoveWorktree,
  pruneOrphanWorktrees: vi.fn().mockReturnValue(okAsync(0)),
  getStatusSummary: mockGetStatusSummary,
  checkWorktreePathInProject: mockCheckWorktreePathInProject,
  previewWorktree: vi.fn(),
  removeBranch: vi.fn().mockReturnValue(okAsync(undefined)),
  worktreeUnsavedWork: mockWorktreeUnsavedWork,
  branchRemovalFacts: mockBranchRemovalFacts,
}));

const { mockRequireProject } = (() => ({
  mockRequireProject: vi.fn(),
}))();

mock.module('../../utils/route-helpers.js', () => ({
  requireProject: mockRequireProject,
}));

mock.module('../../services/project-search-registry.js', () => ({
  projectSearchRegistry: { invalidate: mockInvalidateSearch },
}));

// Removal goes through the workspace module (track-funny-actions, design D3);
// its own steps are covered by workspace-cleanup.test.ts.
const { mockCleanupWorkspace, mockPruneOrphans, mockDeleteBranch } = (() => ({
  mockCleanupWorkspace: vi.fn(),
  mockPruneOrphans: vi.fn(),
  mockDeleteBranch: vi.fn(),
}))();

mock.module('../../services/workspace-cleanup.js', () => ({
  cleanupWorkspace: mockCleanupWorkspace,
  deleteBranch: mockDeleteBranch,
  pruneOrphans: mockPruneOrphans,
  createWorkspaceCleanup: unmockedExport,
  removeScratchWorkspace: unmockedExport,
}));

// Import after mocks
import { worktreeRoutes } from '../../routes/worktrees.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

describe('Worktree Routes', () => {
  let app: Hono;

  beforeEach(() => {
    mockListWorktrees.mockReset();
    mockCreateWorktree.mockReset();
    mockRemoveWorktree.mockReset();
    mockGetStatusSummary.mockReset();
    mockCheckWorktreePathInProject.mockReset();
    mockInvalidateSearch.mockReset();
    mockWorktreeUnsavedWork.mockReset();
    mockRequireProject.mockReset();
    mockCleanupWorkspace.mockReset();
    mockPruneOrphans.mockReset();
    mockDeleteBranch.mockReset();
    mockBranchRemovalFacts.mockReset();
    mockCleanupWorkspace.mockReturnValue(okAsync({ effects: [] }));
    mockPruneOrphans.mockResolvedValue({ finished: Promise.resolve(0) });

    mockListWorktrees.mockReturnValue(ok([{ path: '/tmp/wt1', branch: 'feature/x' }]));
    mockCreateWorktree.mockReturnValue(ok('/tmp/wt-new'));
    mockRemoveWorktree.mockReturnValue(okAsync(undefined));
    mockGetStatusSummary.mockReturnValue(
      okAsync({ unpushedCommitCount: 0, dirtyFileCount: 0, hasRemoteBranch: true }),
    );
    mockCheckWorktreePathInProject.mockReturnValue(null); // null = passes containment
    mockInvalidateSearch.mockReturnValue(okAsync(false));
    mockRequireProject.mockReturnValue(ok({ id: 'p1', path: '/tmp/project', name: 'Test' }));

    app = new Hono();
    app.route('/worktrees', worktreeRoutes);
  });

  test('GET /worktrees returns 400 without projectId', async () => {
    const res = await app.request('/worktrees');
    expect(res.status).toBe(400);
  });

  test('GET /worktrees returns worktree list', async () => {
    const res = await app.request('/worktrees?projectId=p1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
  });

  test('GET /worktrees answers while orphan folders are still being removed', async () => {
    mockPruneOrphans.mockResolvedValue({ finished: new Promise<number>(() => {}) });
    const res = await app.request('/worktrees?projectId=p1');
    expect(res.status).toBe(200);
  });

  test('GET /worktrees returns 404 when project not found', async () => {
    mockRequireProject.mockReturnValue(err({ type: 'NOT_FOUND', message: 'Project not found' }));
    const res = await app.request('/worktrees?projectId=nonexistent');
    expect(res.status).toBe(404);
  });

  test('POST /worktrees creates a worktree', async () => {
    const res = await app.request('/worktrees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        branchName: 'feature/new',
        baseBranch: 'main',
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.path).toBe('/tmp/wt-new');
    expect(body.branch).toBe('feature/new');
  });

  test('POST /worktrees returns 404 when project not found', async () => {
    mockRequireProject.mockReturnValue(err({ type: 'NOT_FOUND', message: 'Project not found' }));
    const res = await app.request('/worktrees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'nonexistent',
        branchName: 'feature/new',
        baseBranch: 'main',
      }),
    });
    expect(res.status).toBe(404);
  });

  test('DELETE /worktrees removes a worktree through the workspace module', async () => {
    const res = await app.request('/worktrees', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        worktreePath: '/tmp/wt1',
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockCleanupWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'p1',
        projectPath: '/tmp/project',
        worktreePath: '/tmp/wt1',
        deleteBranch: false,
        reason: 'manual',
        threadId: null,
      }),
    );
  });

  // The unsaved-work check reads a folder that exists; one that is gone is skipped.
  const existingWorktree = mkdtempSync(join(tmpdir(), 'funny-wt-'));
  const removeUnchanged = (worktreePath = existingWorktree) =>
    app.request('/worktrees/remove-unchanged', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', worktreePath, deleteBranch: true, branchName: 'b' }),
    });

  test('POST /worktrees/remove-unchanged removes a worktree with nothing to lose', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    mockWorktreeUnsavedWork.mockReturnValue(okAsync({ dirtyFileCount: 0, unpushedCommitCount: 0 }));
    const res = await removeUnchanged();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: true });
    expect(mockCleanupWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: existingWorktree, branch: 'b', deleteBranch: true }),
    );
  });

  // A worktree removed by hand left its path on the thread: reading its state
  // failed, the server took that as "not checked", and a factory retry was
  // refused forever.
  test('POST /worktrees/remove-unchanged clears a worktree whose folder is already gone', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    mockWorktreeUnsavedWork.mockReturnValue(
      err({ type: 'INTERNAL', message: 'Could not read the state of the worktree' }),
    );
    const gone = join(existingWorktree, 'removed-by-hand');
    const res = await removeUnchanged(gone);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: true });
    expect(mockWorktreeUnsavedWork).not.toHaveBeenCalled();
    expect(mockCleanupWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: gone }),
    );
  });

  test('POST /worktrees/remove-unchanged keeps a worktree with uncommitted files', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    mockWorktreeUnsavedWork.mockReturnValue(
      okAsync({ dirtyFileCount: 85, unpushedCommitCount: 0 }),
    );
    const res = await removeUnchanged();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      removed: false,
      dirtyFileCount: 85,
      unpushedCommitCount: 0,
    });
    expect(mockCleanupWorkspace).not.toHaveBeenCalled();
  });

  test('POST /worktrees/remove-unchanged keeps a worktree with unpushed commits', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    mockWorktreeUnsavedWork.mockReturnValue(okAsync({ dirtyFileCount: 0, unpushedCommitCount: 2 }));
    const res = await removeUnchanged();
    expect((await res.json()).removed).toBe(false);
    expect(mockCleanupWorkspace).not.toHaveBeenCalled();
  });

  test('POST /worktrees/remove-unchanged keeps a worktree whose state cannot be read', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    mockWorktreeUnsavedWork.mockReturnValue(
      err({ type: 'INTERNAL', message: 'Could not read the state of the worktree' }),
    );
    const res = await removeUnchanged();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(mockCleanupWorkspace).not.toHaveBeenCalled();
  });

  test('POST /worktrees/remove-unchanged rejects a path outside the project worktrees', async () => {
    mockCheckWorktreePathInProject.mockReturnValue({ type: 'BAD_REQUEST', message: 'outside' });
    const res = await removeUnchanged('/etc');
    expect(res.status).toBe(400);
    expect(mockWorktreeUnsavedWork).not.toHaveBeenCalled();
    expect(mockCleanupWorkspace).not.toHaveBeenCalled();
  });

  test('DELETE /worktrees forwards the reason and thread the server sends', async () => {
    const res = await app.request('/worktrees', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        worktreePath: '/tmp/wt1',
        branchName: 'feature/x',
        deleteBranch: true,
        reason: 'thread-archived',
        threadId: 't1',
      }),
    });
    expect(res.status).toBe(200);
    expect(mockCleanupWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'feature/x',
        deleteBranch: true,
        reason: 'thread-archived',
        threadId: 't1',
      }),
    );
  });

  test('DELETE /worktrees refuses an unknown reason', async () => {
    const res = await app.request('/worktrees', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', worktreePath: '/tmp/wt1', reason: 'because' }),
    });
    expect(res.status).toBe(400);
    expect(mockCleanupWorkspace).not.toHaveBeenCalled();
  });

  /*
   * Security CR-3 — the workspace module refuses a path that is not a
   * worktree of the project; the route must forward that error.
   */
  test('DELETE /worktrees surfaces a refused target', async () => {
    mockCleanupWorkspace.mockReturnValue(
      errAsync({
        type: 'BAD_REQUEST',
        message: "worktreePath is not one of the project's worktree directories",
      }),
    );
    const res = await app.request('/worktrees', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        worktreePath: '/etc',
      }),
    });
    expect(res.status).toBe(400);
  });

  test('GET /worktrees prunes orphans through the workspace module', async () => {
    await app.request('/worktrees?projectId=p1');
    expect(mockPruneOrphans).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', projectPath: '/tmp/project' }),
    );
  });

  /*
   * Security ME-1 — `GET /worktrees/status` calls `checkWorktreePathInProject`
   * BEFORE invoking the status helper. A worktreePath outside the project
   * base must short-circuit with 400 and the status helper must not even
   * be called.
   */
  test('GET /worktrees/status rejects worktreePath outside project base', async () => {
    mockCheckWorktreePathInProject.mockReturnValue({
      type: 'BAD_REQUEST',
      message: "worktreePath is not one of the project's worktree directories",
    });
    const res = await app.request('/worktrees/status?projectId=p1&worktreePath=/etc');
    expect(res.status).toBe(400);
    expect(mockGetStatusSummary).not.toHaveBeenCalled();
  });

  test('GET /worktrees/status passes through when containment check passes', async () => {
    mockCheckWorktreePathInProject.mockReturnValue(null);
    const res = await app.request(
      '/worktrees/status?projectId=p1&worktreePath=/tmp/project/.funny-worktrees/project/feature',
    );
    expect(res.status).toBe(200);
    expect(mockGetStatusSummary).toHaveBeenCalled();
  });

  test('GET /worktrees/branch answers what deleting the branch would do', async () => {
    const facts = {
      branch: 'feature',
      exists: true,
      defaultBranch: 'main',
      unmergedCommits: 2,
      checkedOutAt: null,
      hasRemote: true,
    };
    mockBranchRemovalFacts.mockReturnValue(okAsync(facts));
    const res = await app.request('/worktrees/branch?projectId=p1&branch=feature');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(facts);
    expect(mockBranchRemovalFacts).toHaveBeenCalledWith('/tmp/project', 'feature');
  });

  test('GET /worktrees/branch refuses a branch git would read as an option', async () => {
    const res = await app.request('/worktrees/branch?projectId=p1&branch=--all');
    expect(res.status).toBe(400);
    expect(mockBranchRemovalFacts).not.toHaveBeenCalled();
  });

  test('POST /worktrees/delete-branch deletes through the workspace module', async () => {
    mockDeleteBranch.mockReturnValue(okAsync({ effects: [] }));
    const res = await app.request('/worktrees/delete-branch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: 'p1',
        branch: 'feature',
        where: 'local',
        confirmedUnmergedCommits: 2,
      }),
    });
    expect(res.status).toBe(200);
    expect(mockDeleteBranch).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/tmp/project',
        branch: 'feature',
        where: 'local',
        confirmedUnmergedCommits: 2,
      }),
    );
  });

  test('POST /worktrees/delete-branch answers a refused deletion with its status', async () => {
    mockDeleteBranch.mockReturnValue(
      errAsync({ type: 'CONFLICT', message: 'feature has 2 commit(s) not in main' }),
    );
    const res = await app.request('/worktrees/delete-branch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1', branch: 'feature', where: 'local' }),
    });
    expect(res.status).toBe(409);
  });
});
