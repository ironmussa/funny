import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { badRequest } from '@funny/shared/errors';
import { mocked } from '@funny/test-kit';
import { Hono } from 'hono';
import { errAsync, okAsync } from 'neverthrow';

import type { HonoEnv } from '../../types/hono-env.js';

const realFs = { ...(await import('node:fs')) };
/** Real `Stats` for a directory, so the mocked stat answers like the real one. */
const DIRECTORY_STATS = realFs.statSync(tmpdir());

const mocks = (() => ({
  getThread: vi.fn(),
  listThreads: vi.fn(),
  getProject: vi.fn(),
  isProjectInOrg: vi.fn(),
  resolveProjectPath: vi.fn(),
  stageFiles: vi.fn(),
  gitServiceStage: vi.fn(),
  getDiff: vi.fn(),
  getDiffSummary: vi.fn(),
  getSingleFileDiff: vi.fn(),
  resolveBranchWorktreePath: vi.fn(),
  getStatusSummary: vi.fn(),
  commit: vi.fn(),
  gitRead: vi.fn(),
  push: vi.fn(),
  pull: vi.fn(),
  fetchRemote: vi.fn(),
  getRemoteUrl: vi.fn(),
  gitServicePush: vi.fn(),
  gitServicePull: vi.fn(),
  setOrigin: vi.fn(),
  publishRepo: vi.fn(),
  listGitHubOrgs: vi.fn(),
  gitServiceMerge: vi.fn(),
  gitServiceMergeCurrentBranchInto: vi.fn(),
  gitServiceRebaseCurrentBranchOnto: vi.fn(),
  gitServiceCreatePR: vi.fn(),
  executeWorkflow: vi.fn(),
  isWorkflowActive: vi.fn(),
  getLog: vi.fn(),
  getGraphLog: vi.fn(),
  getGraphAuthors: vi.fn(),
  getBranchUncommittedStats: vi.fn(),
  resolveGraphFocus: vi.fn(),
  listBranchRefs: vi.fn(),
  getDefaultBranch: vi.fn(),
  getPRForBranch: vi.fn(),
  getRebaseReflogEvents: vi.fn(),
  getUnpushedHashes: vi.fn(),
  getUnpulledHashes: vi.fn(),
  getCachedPR: vi.fn(),
  getLastKnownPR: vi.fn(),
  schedulePRLookup: vi.fn(),
  emitPRUpdateForThread: vi.fn(),
  stashList: vi.fn(),
  stash: vi.fn(),
  stashShow: vi.fn(),
  stashFileDiff: vi.fn(),
  gitServiceStash: vi.fn(),
  gitServicePopStash: vi.fn(),
  gitServiceDropStash: vi.fn(),
}))();

const actualFs = { ...(await import('fs')) };
mock.module('fs', () => {
  const actual = actualFs;
  return {
    ...actual,
    existsSync: vi.fn(() => true),
  };
});

const actualFsPromises = { ...(await import('node:fs/promises')) };
mock.module('node:fs/promises', () => ({ ...actualFsPromises, stat: vi.fn() }));

mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
  listThreads: mocks.listThreads,
}));

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: {
      getProject: mocks.getProject,
      isProjectInOrg: mocks.isProjectInOrg,
      resolveProjectPath: mocks.resolveProjectPath,
    },
  }),
}));

const actualFunnyCoreGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => {
  const actual = actualFunnyCoreGit;
  return {
    ...actual,
    stageFiles: mocks.stageFiles,
    unstageFiles: vi.fn(),
    invalidateStatusCache: vi.fn(),
    getDiff: mocks.getDiff,
    getDiffSummary: mocks.getDiffSummary,
    getSingleFileDiff: mocks.getSingleFileDiff,
    resolveBranchWorktreePath: mocks.resolveBranchWorktreePath,
    getStatusSummary: mocks.getStatusSummary,
    commit: mocks.commit,
    gitRead: mocks.gitRead,
    push: mocks.push,
    pull: mocks.pull,
    fetchRemote: mocks.fetchRemote,
    getRemoteUrl: mocks.getRemoteUrl,
    setOrigin: mocks.setOrigin,
    publishRepo: mocks.publishRepo,
    listGitHubOrgs: mocks.listGitHubOrgs,
    deriveGitSyncState: vi.fn(() => 'synced'),
    getLog: mocks.getLog,
    getGraphLog: mocks.getGraphLog,
    getGraphAuthors: mocks.getGraphAuthors,
    getBranchUncommittedStats: mocks.getBranchUncommittedStats,
    resolveGraphFocus: mocks.resolveGraphFocus,
    listBranchRefs: mocks.listBranchRefs,
    getDefaultBranch: mocks.getDefaultBranch,
    getPRForBranch: mocks.getPRForBranch,
    getRebaseReflogEvents: mocks.getRebaseReflogEvents,
    getUnpushedHashes: mocks.getUnpushedHashes,
    getUnpulledHashes: mocks.getUnpulledHashes,
    stashList: mocks.stashList,
    stash: mocks.stash,
    stashShow: mocks.stashShow,
    stashFileDiff: mocks.stashFileDiff,
    findWorktreeForBranch: vi.fn(() => okAsync(null)),
  };
});

const actualRoutesGitHelpers = { ...(await import('../../routes/git/helpers.js')) };
// Destructive commands save an undo snapshot first (track-user-and-scheduled-
// actions); its own steps are covered by git-undo.test.ts. Here the wrappers
// pass straight through to the command and record what they were given.
const destructiveCalls: Array<{ action: string; target: unknown; arg: unknown }> = [];
const destructiveMocks = {
  revert: vi.fn(() => okAsync(undefined)),
  resetHard: vi.fn(() => okAsync('HEAD is now at abc')),
};
mock.module('../../services/git-destructive.js', () => ({
  threadTarget: async (userId: string, threadId: string, cwd: string) => ({
    userId,
    threadId,
    cwd,
    projectId: 'p1',
  }),
  discardTracked: (target: unknown, paths: unknown, run: () => unknown) => {
    destructiveCalls.push({ action: 'discard', target, arg: paths });
    return run();
  },
  resetHardTracked: (target: unknown, hash: unknown, run: () => unknown) => {
    destructiveCalls.push({ action: 'reset-hard', target, arg: hash });
    return run();
  },
  stashDropTracked: (target: unknown, stashIndex: unknown, run: () => unknown) => {
    destructiveCalls.push({ action: 'stash-drop', target, arg: stashIndex });
    return run();
  },
}));

mock.module('../../routes/git/helpers.js', () => {
  const actual = actualRoutesGitHelpers;
  return {
    ...actual,
    getCachedPR: mocks.getCachedPR,
    getListedPR: mocks.getCachedPR,
    getLastKnownPR: mocks.getLastKnownPR,
    scheduleBackgroundFetch: vi.fn(),
    schedulePRLookup: mocks.schedulePRLookup,
    // Per branch, as the real one does below its bulk threshold (pr-info-cache.test.ts covers the listing).
    schedulePRLookups: (opts: {
      projectPath: string;
      branches: Iterable<string>;
      ghEnv?: Record<string, string>;
      onUpdate?: (branch: string, pr: unknown) => void;
    }) =>
      Promise.all(
        [...opts.branches].map((branch) =>
          mocks.schedulePRLookup({
            projectPath: opts.projectPath,
            branch,
            ghEnv: opts.ghEnv,
            onUpdate: (pr: unknown) => opts.onUpdate?.(branch, pr),
          }),
        ),
      ).then(() => {}),
    emitPRUpdateForThread: mocks.emitPRUpdateForThread,
  };
});

mock.module('../../services/git-workflow-service.js', () => ({
  executeWorkflow: mocks.executeWorkflow,
  isWorkflowActive: mocks.isWorkflowActive,
}));

const actualServicesGitService = { ...(await import('../../services/git-service.js')) };
mock.module('../../services/git-service.js', () => {
  const actual = actualServicesGitService;
  const resolveIdentity = vi.fn(async (_userId: string, _projectId?: string) => undefined);
  return {
    ...actual,
    stage: mocks.gitServiceStage,
    pushChanges: mocks.gitServicePush,
    pullChanges: mocks.gitServicePull,
    merge: mocks.gitServiceMerge,
    mergeCurrentBranchInto: mocks.gitServiceMergeCurrentBranchInto,
    rebaseCurrentBranchOnto: mocks.gitServiceRebaseCurrentBranchOnto,
    createPullRequest: mocks.gitServiceCreatePR,
    stashChanges: mocks.gitServiceStash,
    popStash: mocks.gitServicePopStash,
    dropStash: mocks.gitServiceDropStash,
    revert: destructiveMocks.revert,
    resetHard: destructiveMocks.resetHard,
    resolveIdentity,
    // Thread routes resolve identity via the thread's project; delegate so
    // tests that stub resolveIdentity cover both paths.
    resolveThreadIdentity: vi.fn((userId: string) => resolveIdentity(userId)),
  };
});

mock.module('../../lib/telemetry.js', () => ({
  metric: vi.fn(),
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { gitRoutes } from '../../routes/git.js';
import { getCachedPR, schedulePRLookup } from '../../routes/git/helpers.js';
import { resolveIdentity } from '../../services/git-service.js';
import { wsBroker } from '../../services/ws-broker.js';

function makeApp() {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    c.set('organizationId', null);
    return next();
  });
  app.route('/api/git', gitRoutes);
  return app;
}

describe('gitRoutes (mounted)', () => {
  beforeEach(() => {
    mocked(stat).mockResolvedValue(DIRECTORY_STATS);
    vi.clearAllMocks();
    mocks.stageFiles.mockReturnValue(okAsync(undefined));
    mocks.gitServiceStage.mockReturnValue(okAsync(undefined));
    mocks.getDiff.mockReturnValue(okAsync({ files: [], summary: { additions: 0, deletions: 0 } }));
    mocks.getDiffSummary.mockReturnValue(okAsync({ files: [], truncated: false }));
    mocks.getSingleFileDiff.mockReturnValue(okAsync('diff --git a/a.ts'));
    mocks.resolveBranchWorktreePath.mockReturnValue(okAsync('/wt/branch'));
    mocks.getStatusSummary.mockReturnValue(
      okAsync({
        branch: 'main',
        ahead: 0,
        behind: 0,
        staged: 0,
        unstaged: 1,
        untracked: 0,
      }),
    );
    mocks.commit.mockReturnValue(okAsync('committed'));
    mocks.gitRead.mockImplementation((args: string[]) =>
      Promise.resolve(
        args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree'
          ? { exitCode: 0, stdout: 'true\n', stderr: '' }
          : { exitCode: 0, stdout: 'abc123def\n', stderr: '' },
      ),
    );
    mocks.push.mockReturnValue(okAsync('pushed to origin'));
    mocks.pull.mockReturnValue(okAsync('already up to date'));
    mocks.fetchRemote.mockReturnValue(okAsync(undefined));
    mocks.getRemoteUrl.mockReturnValue(okAsync('https://github.com/org/repo.git'));
    mocks.gitServicePush.mockReturnValue(okAsync('thread push ok'));
    mocks.gitServicePull.mockReturnValue(okAsync('thread pull ok'));
    mocks.setOrigin.mockReturnValue(okAsync(undefined));
    mocks.publishRepo.mockReturnValue(okAsync('https://github.com/acme/new-repo.git'));
    mocks.listGitHubOrgs.mockReturnValue(okAsync([{ login: 'acme' }]));
    mocks.gitServiceMerge.mockReturnValue(okAsync('merged into main'));
    mocks.gitServiceMergeCurrentBranchInto.mockReturnValue(okAsync('merged into master'));
    mocks.gitServiceRebaseCurrentBranchOnto.mockReturnValue(okAsync('rebased onto master'));
    mocks.gitServiceCreatePR.mockReturnValue(okAsync('https://github.com/acme/repo/pull/42'));
    mocks.executeWorkflow.mockReturnValue({ workflowId: 'wf-test-1' });
    mocks.isWorkflowActive.mockReturnValue(false);
    mocks.getLog.mockReturnValue(
      okAsync([
        { hash: 'abc111', message: 'init', author: 'a', date: '2026-01-01' },
        { hash: 'def222', message: 'feat', author: 'b', date: '2026-01-02' },
      ]),
    );
    mocks.getGraphLog.mockReturnValue(
      okAsync([
        {
          hash: 'abc111',
          shortHash: 'abc',
          author: 'a',
          authorEmail: 'a@x',
          committer: 'a',
          committerEmail: 'a@x',
          relativeDate: '1d',
          message: 'init',
          body: '',
          parentHashes: [],
          refs: [{ name: 'main', kind: 'local' }],
          headBranch: 'main',
        },
        {
          hash: 'def222',
          shortHash: 'def',
          author: 'b',
          authorEmail: 'b@x',
          committer: 'b',
          committerEmail: 'b@x',
          relativeDate: '2d',
          message: 'feat',
          body: '',
          parentHashes: ['abc111'],
          refs: [],
          headBranch: null,
        },
      ]),
    );
    mocks.getRebaseReflogEvents.mockReturnValue(
      okAsync([
        {
          id: 'HEAD@{1}..HEAD@{0}',
          kind: 'rebase',
          label: 'rebase',
          branch: 'feature',
          onto: 'main',
          startedAt: '2026-06-20T19:51:20-06:00',
          finishedAt: '2026-06-20T20:17:55-06:00',
          startHash: 'aaa111',
          startShortHash: 'aaa111',
          finishHash: 'def222',
          finishShortHash: 'def',
          completed: true,
          steps: [],
          commitHashes: ['def222'],
          commitPairs: [],
        },
      ]),
    );
    mocks.getUnpushedHashes.mockReturnValue(okAsync(new Set(['def222'])));
    mocks.getUnpulledHashes.mockReturnValue(okAsync(new Set()));
    mocks.getPRForBranch.mockResolvedValue(null);
    mocks.getCachedPR.mockReturnValue(undefined);
    mocks.getLastKnownPR.mockReturnValue(undefined);
    mocks.getDefaultBranch.mockReturnValue(okAsync('main'));
    mocks.schedulePRLookup.mockReset();
    mocks.emitPRUpdateForThread.mockReset();
    mocks.stashList.mockReturnValue(okAsync([{ index: 0, message: 'wip' }]));
    mocks.stash.mockReturnValue(okAsync('Saved working directory'));
    mocks.stashShow.mockReturnValue(okAsync([{ path: 'src/a.ts', status: 'modified' }]));
    mocks.stashFileDiff.mockReturnValue(okAsync('diff --git a/src/a.ts'));
    mocks.gitServiceStash.mockReturnValue(okAsync('thread stash saved'));
    mocks.gitServicePopStash.mockReturnValue(okAsync('popped stash@{0}'));
    mocks.gitServiceDropStash.mockReturnValue(okAsync('dropped stash@{0}'));
    mocked(resolveIdentity).mockResolvedValue(undefined);
    mocks.listThreads.mockResolvedValue({ threads: [] });
    mocks.isProjectInOrg.mockResolvedValue(false);
    mocks.resolveProjectPath.mockReturnValue(errAsync(badRequest('no collaborator path')));
    mocks.getProject.mockResolvedValue({
      id: 'p1',
      userId: 'user-1',
      path: '/tmp/repo',
    });
  });

  test.each(['remote-url', 'reflog-events', 'log'])(
    'GET project/%s explains a missing folder without running Git',
    async (endpoint) => {
      mocked(stat).mockImplementation(async () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      });
      const res = await makeApp().request(`/api/git/project/p1/${endpoint}`);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('/tmp/repo');
      expect(body.error).toContain('moved or deleted');
      expect(body.error).toContain('Restore it');
      expect(mocks.gitRead).not.toHaveBeenCalled();
      expect(mocks.getRemoteUrl).not.toHaveBeenCalled();
      expect(mocks.getRebaseReflogEvents).not.toHaveBeenCalled();
      expect(mocks.getLog).not.toHaveBeenCalled();
    },
  );

  test('scratch guard returns 400 for scratch threads (:threadId path)', async () => {
    mocks.getThread.mockResolvedValue({ id: 't-scratch', isScratch: true, userId: 'user-1' });
    const app = makeApp();

    const res = await app.request('/api/git/t-scratch/log');

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('git-not-allowed-for-scratch');
    expect(mocks.getLog).not.toHaveBeenCalled();
  });

  describe('worktree checkout missing', () => {
    const removedWorktree = {
      id: 't-gone',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      mode: 'worktree',
      worktreePath: '/wt/gone',
    };

    beforeEach(() => {
      mocks.getThread.mockResolvedValue(removedWorktree);
      mocked(existsSync).mockImplementation((path) => String(path) !== join('/wt/gone', '.git'));
    });

    test.each(['log', 'graph-log', 'diff/summary', 'status'])(
      'GET /api/git/:threadId/%s answers 409 worktree-missing',
      async (route) => {
        const res = await makeApp().request(`/api/git/t-gone/${route}`);

        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.code).toBe('worktree-missing');
        expect(body.error).toContain('/wt/gone');
        // It says what is missing, never who removed it or that its branch is there.
        expect(body.error).not.toMatch(/outside funny|branch/i);
        expect(mocks.gitRead).not.toHaveBeenCalled();
        expect(mocks.getLog).not.toHaveBeenCalled();
      },
    );

    test('a project route with ?threadId= answers 409 worktree-missing', async () => {
      const res = await makeApp().request('/api/git/project/p1/log?threadId=t-gone');

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('worktree-missing');
    });

    test('a worktree whose .git is present passes through', async () => {
      mocked(existsSync).mockReturnValue(true);
      mocks.getThread.mockResolvedValue({ ...removedWorktree, worktreePath: '/wt/thread' });

      const res = await makeApp().request('/api/git/t-gone/diff');

      expect(res.status).toBe(200);
    });
  });

  test('scratch guard returns 400 for scratch threads (threadId query)', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't-scratch',
      isScratch: true,
      userId: 'user-1',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stage?threadId=t-scratch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['a.ts'] }),
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('git-not-allowed-for-scratch');
    expect(mocks.stageFiles).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/stage stages files for owned project', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['src/a.ts'] }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.stageFiles).toHaveBeenCalledWith('/tmp/repo', ['src/a.ts']);
  });

  test('POST /api/git/project/:projectId/stage rejects foreign project', async () => {
    mocks.getProject.mockResolvedValue({
      id: 'p1',
      userId: 'other-user',
      path: '/tmp/repo',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['a.ts'] }),
    });

    expect(res.status).toBe(403);
    expect(mocks.stageFiles).not.toHaveBeenCalled();
  });

  test('POST /api/git/:threadId/stage uses thread cwd', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['b.ts'] }),
    });

    expect(res.status).toBe(200);
    expect(mocks.gitServiceStage).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread', ['b.ts']);
  });

  test('GET /api/git/:threadId/diff returns diff payload', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/diff');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      files: [],
      summary: { additions: 0, deletions: 0 },
    });
    expect(mocks.getDiff).toHaveBeenCalledWith('/wt/thread');
  });

  test('GET /api/git/project/:projectId/diff/summary returns summary', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/diff/summary');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ files: [], truncated: false });
    expect(mocks.getDiffSummary).toHaveBeenCalledWith('/tmp/repo', {
      excludePatterns: undefined,
      maxFiles: undefined,
      onChanged: expect.any(Function),
    });
  });

  test('GET /api/git/project/:projectId/diff/summary returns work-tree errors', async () => {
    mocks.gitRead.mockResolvedValueOnce({
      exitCode: 128,
      stdout: '',
      stderr: 'fatal: this operation must be run in a work tree',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/diff/summary');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        'Git working tree unavailable: fatal: this operation must be run in a work tree. This path may be a bare repository or not a checked-out worktree.',
    });
    expect(mocks.getDiffSummary).not.toHaveBeenCalled();
  });

  describe('typed query parameters', () => {
    beforeEach(() => {
      mocks.getThread.mockResolvedValue({
        id: 't1',
        isScratch: false,
        userId: 'user-1',
        projectId: 'p1',
        worktreePath: '/wt/thread',
        baseBranch: 'develop',
      });
      mocks.getGraphAuthors.mockReturnValue(okAsync([]));
    });

    describe.each(['project/p1', 't1'])('%s/diff/summary?maxFiles=', (target) => {
      const request = (value: string) =>
        makeApp().request(`/api/git/${target}/diff/summary?maxFiles=${value}`);

      test.each(['abc', '-1', '1.5', '3abc'])('%s answers 400', async (value) => {
        const res = await request(value);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toContain('maxFiles');
        expect(mocks.getDiffSummary).not.toHaveBeenCalled();
      });

      test.each([
        ['3', 3],
        ['0', 0],
        ['', undefined],
      ])('"%s" reaches the summary as %p', async (value, maxFiles) => {
        const res = await request(value);
        expect(res.status).toBe(200);
        expect(mocks.getDiffSummary).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ maxFiles }),
        );
      });
    });

    test.each([
      ['', true],
      ['all=true', true],
      ['all=false', false],
      ['all=maybe', true],
      ['all=false&refs=nope', false],
      [`all=false&remotes=${'x'.repeat(1001)}`, false],
    ])('the graph routes read "%s" as all=%p', async (query, all) => {
      for (const target of ['project/p1', 't1']) {
        for (const [route, reader] of [
          ['graph-log', mocks.getGraphLog],
          ['graph-authors', mocks.getGraphAuthors],
        ] as const) {
          reader.mockClear();
          const res = await makeApp().request(`/api/git/${target}/${route}?${query}`);
          expect(res.status).toBe(200);
          expect(reader).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ all }));
        }
      }
    });

    test.each([
      ['', 'develop'],
      ['all=true', undefined],
      ['all=false', 'develop'],
      ['all=maybe', 'develop'],
    ])('the thread log with "%s" is limited by %p', async (query, baseBranch) => {
      const res = await makeApp().request(`/api/git/t1/log?${query}`);
      expect(res.status).toBe(200);
      expect(mocks.getLog).toHaveBeenCalledWith('/wt/thread', 51, baseBranch, 0);
    });

    test.each([
      ['', false],
      ['&staged=true', true],
      ['&staged=false', false],
      ['&staged=maybe', false],
    ])('the single-file diffs read "%s" as staged=%p', async (query, staged) => {
      for (const target of ['project/p1', 't1']) {
        for (const route of [
          'diff/file?path=a.ts',
          'diff/submodule/file?submodule=sub&path=a.ts',
          'branch-uncommitted/file?branch=feat&path=a.ts',
        ]) {
          mocks.getSingleFileDiff.mockClear();
          const res = await makeApp().request(`/api/git/${target}/${route}${query}`);
          expect(res.status).toBe(200);
          expect(mocks.getSingleFileDiff).toHaveBeenCalledWith(expect.any(String), 'a.ts', staged);
        }
      }
    });
  });

  test('GET /api/git/project/:projectId/status returns sync summary', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/status');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.state).toBe('synced');
    expect(body.branch).toBe('main');
    expect(mocks.getStatusSummary).toHaveBeenCalledWith('/tmp/repo', undefined, undefined, {
      onChanged: expect.any(Function),
    });
  });

  test('GET /api/git/status?projectId= aggregates thread statuses', async () => {
    mocks.listThreads.mockResolvedValue({
      threads: [
        {
          id: 't-wt',
          mode: 'worktree',
          worktreePath: '/wt/a',
          branch: 'feat/a',
          mergedAt: null,
          baseBranch: null,
        },
      ],
    });
    const app = makeApp();

    const res = await app.request('/api/git/status?projectId=p1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.statuses).toBeDefined();
    expect(mocks.listThreads).toHaveBeenCalledWith({
      projectId: 'p1',
      userId: 'user-1',
      isScratch: 'exclude',
    });
    expect(mocks.getPRForBranch).not.toHaveBeenCalled();
    expect(mocks.schedulePRLookup).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath: '/tmp/repo', branch: 'feat/a' }),
    );
  });

  test('GET /api/git/status does not look up a thread called "status"', async () => {
    // The server refuses a thread it does not know, and the refusal is thrown.
    mocks.getThread.mockRejectedValue(new Error('operation is not authorized'));

    const res = await makeApp().request('/api/git/status?projectId=p1');

    expect(res.status).toBe(200);
    expect(mocks.getThread).not.toHaveBeenCalled();
  });

  test('GET /api/git/status without projectId returns 400', async () => {
    const app = makeApp();
    const res = await app.request('/api/git/status');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/projectId required/);
  });

  test('POST /api/git/project/:projectId/commit commits with message', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'feat: tests',
        amend: false,
        noVerify: true,
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.output).toBe('committed');
    expect(body.sha).toBe('abc123def');
    expect(mocks.commit).toHaveBeenCalledWith('/tmp/repo', 'feat: tests', undefined, false, true);
  });

  test('POST /api/git/project/:projectId/commit rejects missing message', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/push pushes to remote', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/push', {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'pushed to origin' });
    expect(mocks.push).toHaveBeenCalledWith('/tmp/repo', undefined);
  });

  test('POST /api/git/project/:projectId/pull pulls with strategy', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy: 'rebase' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      output: 'already up to date',
    });
    expect(mocks.pull).toHaveBeenCalledWith('/tmp/repo', 'rebase', undefined);
  });

  test('POST /api/git/project/:projectId/fetch fetches remote refs', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/fetch', {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.fetchRemote).toHaveBeenCalledWith('/tmp/repo', undefined);
  });

  test('GET /api/git/project/:projectId/remote-url returns origin URL', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/remote-url');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      remoteUrl: 'https://github.com/org/repo.git',
    });
  });

  test('GET /api/git/project/:projectId/gh-orgs returns empty without GitHub token', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/gh-orgs');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orgs: [] });
  });

  test('POST /api/git/:threadId/push uses git-service pushChanges', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/push', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'thread push ok' });
    expect(mocks.gitServicePush).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread');
  });

  test('POST /api/git/:threadId/pull uses git-service pullChanges', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy: 'merge' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'thread pull ok' });
    expect(mocks.gitServicePull).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread', 'merge');
  });

  test('POST /api/git/:threadId/fetch fetches for thread cwd', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/fetch', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.fetchRemote).toHaveBeenCalledWith('/wt/thread', undefined);
  });

  test('POST /api/git/project/:projectId/remote sets origin URL', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/acme/repo.git' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.setOrigin).toHaveBeenCalledWith('/tmp/repo', 'https://github.com/acme/repo.git');
  });

  test('POST /api/git/project/:projectId/remote rejects invalid URL', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'not-a-valid-remote' }),
    });

    expect(res.status).toBe(400);
    expect(mocks.setOrigin).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/publish requires GitHub token', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'new-repo', private: true }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/GitHub token required/);
    expect(mocks.publishRepo).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/publish creates GitHub repo', async () => {
    mocked(resolveIdentity).mockResolvedValueOnce({
      githubToken: 'ghp_publish',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'new-repo', org: 'acme', private: false }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      repoUrl: 'https://github.com/acme/new-repo.git',
    });
    expect(mocks.publishRepo).toHaveBeenCalledWith(
      '/tmp/repo',
      { name: 'new-repo', org: 'acme', private: false },
      { GH_TOKEN: 'ghp_publish' },
    );
  });

  test('GET /api/git/project/:projectId/gh-orgs lists orgs when token present', async () => {
    mocked(resolveIdentity).mockResolvedValueOnce({
      githubToken: 'ghp_orgs',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/gh-orgs');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orgs: [{ login: 'acme' }] });
    expect(mocks.listGitHubOrgs).toHaveBeenCalledWith('/tmp/repo', {
      GH_TOKEN: 'ghp_orgs',
    });
  });

  test('POST /api/git/:threadId/merge returns error when merge fails', async () => {
    mocks.gitServiceMerge.mockReturnValueOnce(errAsync(badRequest('merge conflict')));
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/merge',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetBranch: 'main',
        push: false,
        cleanup: false,
      }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('merge conflict');
  });

  test('POST /api/git/:threadId/pr returns error when PR creation fails', async () => {
    mocks.gitServiceCreatePR.mockReturnValueOnce(errAsync(badRequest('no github token')));
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/pr',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/pr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'PR', body: '' }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('no github token');
  });

  test('POST /api/git/:threadId/workflow rejects invalid file paths', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'commit',
        message: 'wip',
        filesToStage: ['../../../etc/passwd'],
      }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Invalid path/);
    expect(mocks.executeWorkflow).not.toHaveBeenCalled();
  });

  test('POST /api/git/:threadId/workflow returns 500 when executeWorkflow throws', async () => {
    mocks.executeWorkflow.mockImplementationOnce(() => {
      throw new Error('workflow engine down');
    });
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'push' }),
    });

    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('workflow engine down');
  });

  test('POST /api/git/:threadId/pr creates pull request', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/pr',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/pr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Add tests',
        body: 'Coverage for git workflow',
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      url: 'https://github.com/acme/repo/pull/42',
    });
    expect(mocks.gitServiceCreatePR).toHaveBeenCalledWith({
      threadId: 't1',
      userId: 'user-1',
      cwd: '/wt/thread',
      title: 'Add tests',
      body: 'Coverage for git workflow',
    });
  });

  test('POST /api/git/:threadId/merge merges feature branch', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/merge',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetBranch: 'main',
        push: true,
        cleanup: false,
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'merged into main' });
    expect(mocks.gitServiceMerge).toHaveBeenCalledWith({
      threadId: 't1',
      userId: 'user-1',
      targetBranch: 'main',
      push: true,
      cleanup: false,
    });
  });

  test('POST /api/git/:threadId/merge-current-into merges the current branch into a target branch', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/current',
      baseBranch: 'master',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/merge-current-into', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetBranch: 'master' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'merged into master' });
    expect(mocks.gitServiceMergeCurrentBranchInto).toHaveBeenCalledWith(
      't1',
      'user-1',
      '/wt/thread',
      'master',
      { projectId: 'p1' },
    );
  });

  test('POST /api/git/:threadId/rebase-current-onto rebases the current branch onto a target branch', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/current',
      baseBranch: 'master',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/rebase-current-onto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetBranch: 'master' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'rebased onto master' });
    expect(mocks.gitServiceRebaseCurrentBranchOnto).toHaveBeenCalledWith(
      't1',
      'user-1',
      '/wt/thread',
      'master',
      { projectId: 'p1' },
    );
  });

  test('POST /api/git/:threadId/merge-current-into rejects a missing target branch', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/merge-current-into', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('targetBranch is required');
    expect(mocks.gitServiceMergeCurrentBranchInto).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/merge-current-into operates on the project cwd', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/merge-current-into', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetBranch: 'master' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'merged into master' });
    expect(mocks.gitServiceMergeCurrentBranchInto).toHaveBeenCalledWith(
      'p1',
      'user-1',
      '/tmp/repo',
      'master',
      { projectId: 'p1' },
    );
  });

  test('POST /api/git/project/:projectId/rebase-current-onto operates on the project cwd', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/rebase-current-onto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetBranch: 'master' }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'rebased onto master' });
    expect(mocks.gitServiceRebaseCurrentBranchOnto).toHaveBeenCalledWith(
      'p1',
      'user-1',
      '/tmp/repo',
      'master',
      { projectId: 'p1' },
    );
  });

  test('POST /api/git/:threadId/workflow starts orchestrated workflow', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      branch: 'feat/wf',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'commit', message: 'wip: tests' }),
    });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ workflowId: 'wf-test-1' });
    expect(mocks.executeWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        contextId: 't1',
        threadId: 't1',
        projectId: 'p1',
        userId: 'user-1',
        cwd: '/wt/thread',
        action: 'commit',
      }),
    );
  });

  test('POST /api/git/:threadId/workflow returns 409 when workflow already active', async () => {
    mocks.isWorkflowActive.mockReturnValueOnce(true);
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'push' }),
    });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already in progress/);
    expect(mocks.executeWorkflow).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/workflow rejects merge action', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'merge' }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/requires a thread/);
  });

  test('GET /api/git/:threadId/log scopes to baseBranch by default', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'develop',
    });
    mocks.getUnpushedHashes.mockReturnValueOnce(okAsync(new Set(['def222'])));
    const app = makeApp();

    const res = await app.request('/api/git/t1/log?limit=1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ hash: 'abc111', message: 'init', author: 'a', date: '2026-01-01' }],
      hasMore: true,
      unpushedHashes: [],
      unpulledHashes: [],
    });
    expect(mocks.getLog).toHaveBeenCalledWith('/wt/thread', 2, 'develop', 0);
  });

  test('GET /api/git/:threadId/log with all=true omits baseBranch filter', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'develop',
    });
    const app = makeApp();

    await app.request('/api/git/t1/log?all=true');
    expect(mocks.getLog).toHaveBeenCalledWith('/wt/thread', 51, undefined, 0);
  });

  test('GET /api/git/:threadId/log returns error when git log fails', async () => {
    mocks.getLog.mockReturnValueOnce(errAsync(badRequest('not a git repo')));
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/log');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('not a git repo');
  });

  test('GET /api/git/project/:projectId/log returns paginated entries', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/log?limit=1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ hash: 'abc111', message: 'init', author: 'a', date: '2026-01-01' }],
      hasMore: true,
      unpushedHashes: [],
      unpulledHashes: [],
    });
    expect(mocks.getLog).toHaveBeenCalledWith('/tmp/repo', 2, undefined, 0);
    expect(mocks.getUnpushedHashes).toHaveBeenCalledWith('/tmp/repo');
    expect(mocks.getUnpulledHashes).toHaveBeenCalledWith('/tmp/repo');
  });

  test('GET /api/git/project/:projectId/log returns work-tree errors', async () => {
    mocks.gitRead.mockResolvedValueOnce({
      exitCode: 128,
      stdout: '',
      stderr: 'fatal: this operation must be run in a work tree',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/log');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('fatal: this operation must be run in a work tree');
    expect(mocks.getLog).not.toHaveBeenCalled();
    expect(mocks.getUnpushedHashes).not.toHaveBeenCalled();
    expect(mocks.getUnpulledHashes).not.toHaveBeenCalled();
  });

  test('GET /api/git/project/:projectId/log projects unpushed hashes within the window', async () => {
    const app = makeApp();

    // No limit → default 50, so both entries fit and hasMore is false. def222 is
    // in the unpushed set, so it should surface in unpushedHashes.
    const res = await app.request('/api/git/project/p1/log');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [
        { hash: 'abc111', message: 'init', author: 'a', date: '2026-01-01' },
        { hash: 'def222', message: 'feat', author: 'b', date: '2026-01-02' },
      ],
      hasMore: false,
      unpushedHashes: ['def222'],
      unpulledHashes: [],
    });
    expect(mocks.getLog).toHaveBeenCalledWith('/tmp/repo', 51, undefined, 0);
  });

  test('GET /api/git/project/:projectId/log projects unpulled hashes within the window', async () => {
    mocks.getUnpulledHashes.mockReturnValueOnce(okAsync(new Set(['abc111'])));
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/log');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.unpulledHashes).toEqual(['abc111']);
  });

  test('GET /api/git/project/:projectId/log degrades to empty unpushedHashes when lookup fails', async () => {
    mocks.getUnpushedHashes.mockReturnValueOnce(errAsync(badRequest('no remotes')));
    const app = makeApp();

    // The unpushed lookup failing must not fail the whole request — the log
    // still returns 200 with an empty unpushedHashes list.
    const res = await app.request('/api/git/project/p1/log');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries.length).toBe(2);
    expect(body.hasMore).toBe(false);
    expect(body.unpushedHashes).toEqual([]);
    expect(body.unpulledHashes).toEqual([]);
  });

  test('GET /api/git/project/:projectId/graph-log returns topology + defaults to all refs', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/graph-log?limit=1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasMore).toBe(true);
    expect(body.entries).toEqual([
      {
        hash: 'abc111',
        shortHash: 'abc',
        author: 'a',
        authorEmail: 'a@x',
        committer: 'a',
        committerEmail: 'a@x',
        relativeDate: '1d',
        message: 'init',
        body: '',
        parentHashes: [],
        refs: [{ name: 'main', kind: 'local' }],
        headBranch: 'main',
      },
    ]);
    expect(body.unpushedHashes).toEqual([]);
    expect(body.unpulledHashes).toEqual([]);
    expect(mocks.getGraphLog).toHaveBeenCalledWith('/tmp/repo', {
      limit: 2,
      skip: 0,
      all: true,
      excludeRefs: [],
    });
  });

  test('GET /api/git/project/:projectId/graph-authors walks the same scope as graph-log', async () => {
    mocks.getGraphAuthors.mockReturnValueOnce(okAsync([{ name: 'a', email: 'a@x', commits: 3 }]));
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/graph-authors?all=false');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authors: [{ name: 'a', email: 'a@x', commits: 3 }] });
    expect(mocks.getGraphAuthors).toHaveBeenCalledWith('/tmp/repo', {
      all: false,
      excludeRefs: [],
    });
  });

  test('GET /api/git/project/:projectId/branch-uncommitted-stats passes the listed branches', async () => {
    const stats = [
      {
        branch: 'feat/x',
        worktreePath: '/tmp/wt/feat-x',
        isCurrent: false,
        filesChanged: 2,
        linesAdded: 10,
        linesDeleted: 3,
      },
    ];
    mocks.getBranchUncommittedStats.mockReturnValueOnce(okAsync(stats));
    const app = makeApp();

    const res = await app.request(
      '/api/git/project/p1/branch-uncommitted-stats?branch=feat%2Fx&branch=&branch=a%2Cb',
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stats });
    expect(mocks.getBranchUncommittedStats).toHaveBeenCalledWith('/tmp/repo', ['feat/x', 'a,b'], {
      onChanged: expect.any(Function),
    });
  });

  test('GET /api/git/project/:projectId/branch-uncommitted-stats answers every checked-out branch without a list', async () => {
    mocks.getBranchUncommittedStats.mockReturnValueOnce(okAsync([]));
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/branch-uncommitted-stats');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stats: [] });
    expect(mocks.getBranchUncommittedStats).toHaveBeenLastCalledWith('/tmp/repo', [], {
      onChanged: expect.any(Function),
    });
  });

  test('the stats notice names every branch that changed since the last one', async () => {
    let changed: (branch: string) => void = () => {};
    mocks.getBranchUncommittedStats.mockImplementation(
      (_cwd: string, _branches: string[], options: { onChanged: typeof changed }) => {
        changed = options.onChanged;
        return okAsync([]);
      },
    );
    const emit = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});
    const app = makeApp();
    const url = '/api/git/project/p1/branch-uncommitted-stats';
    await app.request(url);
    vi.useFakeTimers();
    try {
      changed('feat/x');
      vi.advanceTimersByTime(1_000);
      // Another request of the same view, while the notice is pending.
      await app.request(`${url}?branch=other`);
      changed('other');
      changed('feat/x');
      vi.advanceTimersByTime(999);
      expect(emit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      const notice = (branches: string[]): Parameters<typeof wsBroker.emitToUser> => [
        'user-1',
        {
          type: 'git:refs-updated',
          threadId: '',
          data: { projectId: 'p1', changed: ['uncommitted-stats'], branches },
        },
      ];
      expect(emit.mock.calls).toEqual([notice(['feat/x', 'other'])]);

      // The next window starts empty.
      changed('later');
      vi.advanceTimersByTime(2_000);
      expect(emit.mock.calls.slice(1)).toEqual([notice(['later'])]);
    } finally {
      vi.useRealTimers();
      emit.mockRestore();
      mocks.getBranchUncommittedStats.mockReset();
    }
  });

  test('GET /api/git/project/:projectId/graph-log returns work-tree errors', async () => {
    mocks.gitRead.mockResolvedValueOnce({
      exitCode: 128,
      stdout: '',
      stderr: 'fatal: this operation must be run in a work tree',
    });
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/graph-log');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('fatal: this operation must be run in a work tree');
    expect(mocks.getGraphLog).not.toHaveBeenCalled();
  });

  test('GET /api/git/project/:projectId/graph-log annotates branch refs with cached PR metadata', async () => {
    mocked(resolveIdentity).mockResolvedValue({ githubToken: 'ghs_test' });
    mocked(getCachedPR).mockReturnValue({
      prNumber: 42,
      prUrl: 'https://github.com/acme/repo/pull/42',
      prState: 'OPEN',
    });
    mocks.getGraphLog.mockReturnValueOnce(
      okAsync([
        {
          hash: 'abc111',
          shortHash: 'abc',
          author: 'a',
          authorEmail: 'a@x',
          committer: 'a',
          committerEmail: 'a@x',
          relativeDate: '1d',
          message: 'init',
          body: '',
          parentHashes: [],
          refs: [
            { name: 'feature/x', kind: 'local' },
            { name: 'origin/feature/x', kind: 'remote' },
            { name: 'v1.0', kind: 'tag' },
            { name: 'HEAD', kind: 'local' },
          ],
          headBranch: 'feature/x',
        },
      ]),
    );
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/graph-log');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries[0].refs).toEqual([
      {
        name: 'feature/x',
        kind: 'local',
        pullRequest: {
          number: 42,
          url: 'https://github.com/acme/repo/pull/42',
          state: 'OPEN',
        },
      },
      {
        name: 'origin/feature/x',
        kind: 'remote',
        pullRequest: {
          number: 42,
          url: 'https://github.com/acme/repo/pull/42',
          state: 'OPEN',
        },
      },
      { name: 'v1.0', kind: 'tag' },
      { name: 'HEAD', kind: 'local' },
    ]);
    expect(getCachedPR).toHaveBeenCalledTimes(1);
    expect(getCachedPR).toHaveBeenCalledWith('/tmp/repo', 'feature/x');
    expect(schedulePRLookup).not.toHaveBeenCalled();
    expect(mocks.getPRForBranch).not.toHaveBeenCalled();
  });

  test('GET /api/git/project/:projectId/graph-log schedules uncached PR lookups only for visible rows', async () => {
    mocked(resolveIdentity).mockResolvedValue({ githubToken: 'ghs_test' });
    mocks.getGraphLog.mockReturnValueOnce(
      okAsync([
        {
          hash: 'abc111',
          shortHash: 'abc',
          author: 'a',
          authorEmail: 'a@x',
          committer: 'a',
          committerEmail: 'a@x',
          relativeDate: '1d',
          message: 'visible',
          body: '',
          parentHashes: [],
          refs: [{ name: 'feature/visible', kind: 'local' }],
          headBranch: 'feature/visible',
        },
        {
          hash: 'def222',
          shortHash: 'def',
          author: 'b',
          authorEmail: 'b@x',
          committer: 'b',
          committerEmail: 'b@x',
          relativeDate: '2d',
          message: 'lookahead',
          body: '',
          parentHashes: ['abc111'],
          refs: [{ name: 'feature/lookahead', kind: 'local' }],
          headBranch: null,
        },
      ]),
    );
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/graph-log?limit=1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasMore).toBe(true);
    expect(body.entries).toHaveLength(1);
    expect(schedulePRLookup).toHaveBeenCalledTimes(1);
    expect(schedulePRLookup).toHaveBeenCalledWith({
      projectPath: '/tmp/repo',
      branch: 'feature/visible',
      ghEnv: { GH_TOKEN: 'ghs_test' },
      onUpdate: expect.any(Function),
    });
    expect(getCachedPR).not.toHaveBeenCalledWith('/tmp/repo', 'feature/lookahead');
    expect(mocks.getPRForBranch).not.toHaveBeenCalled();
  });

  describe('graph-log PR badge while the PR cache revalidates', () => {
    const PR = { prNumber: 325, prUrl: 'https://github.com/acme/repo/pull/325', prState: 'OPEN' };
    const graphEntry = (branch: string) => ({
      hash: 'abc111',
      shortHash: 'abc',
      author: 'a',
      authorEmail: 'a@x',
      committer: 'a',
      committerEmail: 'a@x',
      relativeDate: '1d',
      message: 'init',
      body: '',
      parentHashes: [],
      refs: [{ name: branch, kind: 'local' }],
      headBranch: branch,
    });
    const lookupFor = (branch: string) =>
      mocks.schedulePRLookup.mock.calls.find(([opts]) => opts.branch === branch)![0];

    test('an expired PR entry keeps the badge and is revalidated in the background', async () => {
      mocks.getLastKnownPR.mockReturnValue(PR);
      mocks.getGraphLog.mockReturnValueOnce(okAsync([graphEntry('feat/pr')]));
      const emit = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});

      const res = await makeApp().request('/api/git/project/p1/graph-log');
      const body = await res.json();

      expect(body.entries[0].refs[0].pullRequest).toEqual({
        number: 325,
        url: PR.prUrl,
        state: 'OPEN',
      });
      lookupFor('feat/pr').onUpdate(PR); // same answer: nothing to reload
      expect(emit).not.toHaveBeenCalled();
      emit.mockRestore();
    });

    test('a PR found after the graph was served tells the client to reload it', async () => {
      mocks.getGraphLog.mockReturnValueOnce(okAsync([graphEntry('feat/new')]));
      const emit = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});

      const res = await makeApp().request('/api/git/project/p1/graph-log');
      expect((await res.json()).entries[0].refs[0].pullRequest).toBeUndefined();

      lookupFor('feat/new').onUpdate(null); // still no PR: nothing to reload
      expect(emit).not.toHaveBeenCalled();
      lookupFor('feat/new').onUpdate(PR);
      expect(emit).toHaveBeenCalledWith('user-1', {
        type: 'git:refs-updated',
        threadId: '',
        data: { projectId: 'p1', changed: ['history'] },
      });
      emit.mockRestore();
    });
  });

  test('GET /api/git/project/:projectId/graph-log?all=false opts out of all refs', async () => {
    const app = makeApp();

    await app.request('/api/git/project/p1/graph-log?all=false');
    expect(mocks.getGraphLog).toHaveBeenCalledWith('/tmp/repo', {
      limit: 51,
      skip: 0,
      all: false,
      excludeRefs: [],
    });
  });

  describe('graph-log?focus=<branch>', () => {
    const focus = {
      tip: 'abc',
      ref: 'refs/heads/lane/x',
      baseRef: 'refs/remotes/origin/main',
      revisions: ['refs/heads/lane/x', '^def'],
      pendingRefs: [],
    };

    test('walks the focused revisions against the default branch and returns the tip', async () => {
      mocks.resolveGraphFocus.mockReturnValueOnce(okAsync(focus));
      const res = await makeApp().request(
        '/api/git/project/p1/graph-log?focus=lane%2Fx&focusPending=true&hideMerged=true',
      );
      expect(res.status).toBe(200);
      expect(mocks.resolveGraphFocus).toHaveBeenCalledWith('/tmp/repo', {
        branch: 'lane/x',
        base: 'main',
        includePending: true,
      });
      expect(mocks.getGraphLog).toHaveBeenCalledWith('/tmp/repo', {
        limit: 51,
        skip: 0,
        revisions: ['refs/heads/lane/x', '^def'],
        boundary: true,
      });
      // The merged-branch filter belongs to the branch scope, not to a focus.
      expect(mocks.listBranchRefs).not.toHaveBeenCalled();
      const body = (await res.json()) as { focus: unknown };
      expect(body.focus).toEqual({ tip: 'abc', ref: focus.ref, baseRef: focus.baseRef });
    });

    test('an empty focusBase hides no base history', async () => {
      mocks.resolveGraphFocus.mockReturnValueOnce(okAsync(focus));
      await makeApp().request('/api/git/project/p1/graph-log?focus=lane%2Fx&focusBase=');
      expect(mocks.resolveGraphFocus).toHaveBeenCalledWith('/tmp/repo', {
        branch: 'lane/x',
        base: null,
        includePending: false,
      });
    });

    test('an unresolvable focus is an error, not an unfocused graph', async () => {
      mocks.resolveGraphFocus.mockReturnValueOnce(errAsync(badRequest('Unknown branch: nope')));
      const res = await makeApp().request('/api/git/project/p1/graph-log?focus=nope');
      expect(res.status).toBe(400);
      expect(mocks.getGraphLog).not.toHaveBeenCalled();
    });
  });

  describe('graph-log?hideMerged=true', () => {
    const pr = (number: number, prState: string) => ({
      prNumber: number,
      prUrl: `https://github.com/o/r/pull/${number}`,
      prState,
    });
    const excludedRefs = () => mocks.getGraphLog.mock.calls.at(-1)![1].excludeRefs;
    const lookupFor = (branch: string) =>
      mocks.schedulePRLookup.mock.calls.find(([opts]) => opts.branch === branch)![0];

    test('leaves out every ref of a branch whose PR is merged', async () => {
      mocks.listBranchRefs.mockReturnValueOnce(
        okAsync([
          { ref: 'refs/heads/main', tip: 'm1' },
          { ref: 'refs/heads/feat/done', tip: 'd1' },
          { ref: 'refs/remotes/origin/feat/done', tip: 'd1' },
          { ref: 'refs/heads/feat/wip', tip: 'w1' },
          { ref: 'refs/heads/feat/unknown', tip: 'u1' },
        ]),
      );
      mocks.getLastKnownPR.mockImplementation((_cwd: string, branch: string) => {
        if (branch === 'feat/done') return pr(7, 'MERGED');
        if (branch === 'feat/wip') return pr(8, 'OPEN');
        return undefined;
      });

      await makeApp().request('/api/git/project/p1/graph-log?hideMerged=true');
      expect(mocks.getGraphLog).toHaveBeenCalledWith('/tmp/repo', {
        limit: 51,
        skip: 0,
        all: true,
        excludeRefs: ['refs/heads/feat/done', 'refs/remotes/origin/feat/done'],
      });
    });

    test('keeps a merged branch hidden after its PR cache entry expires', async () => {
      // The fresh cache (60 s) has nothing; only the last known answer does.
      mocks.listBranchRefs.mockReturnValueOnce(
        okAsync([{ ref: 'refs/heads/feat/done', tip: 'd1' }]),
      );
      mocks.getCachedPR.mockReturnValue(undefined);
      mocks.getLastKnownPR.mockReturnValue(pr(7, 'MERGED'));

      await makeApp().request('/api/git/project/p1/graph-log?hideMerged=true');
      expect(excludedRefs()).toEqual(['refs/heads/feat/done']);
    });

    test('revalidates hidden branches and reloads the graph only when merged-ness changes', async () => {
      mocks.listBranchRefs.mockReturnValueOnce(
        okAsync([
          { ref: 'refs/heads/feat/done', tip: 'd1' },
          { ref: 'refs/heads/feat/new', tip: 'n1' },
        ]),
      );
      mocks.getLastKnownPR.mockImplementation((_cwd: string, branch: string) =>
        branch === 'feat/done' ? pr(7, 'MERGED') : undefined,
      );
      const emit = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});

      await makeApp().request('/api/git/project/p1/graph-log?hideMerged=true');

      lookupFor('feat/done').onUpdate(pr(7, 'MERGED')); // still merged: nothing to reload
      lookupFor('feat/new').onUpdate(pr(9, 'OPEN')); // still visible: nothing to reload
      expect(emit).not.toHaveBeenCalled();
      lookupFor('feat/new').onUpdate(pr(9, 'MERGED'));
      expect(emit).toHaveBeenCalledWith('user-1', {
        type: 'git:refs-updated',
        threadId: '',
        data: { projectId: 'p1', changed: ['history'] },
      });
      // A second change in the same request does not reload the graph again.
      lookupFor('feat/done').onUpdate(pr(7, 'OPEN'));
      expect(emit).toHaveBeenCalledTimes(1);
      emit.mockRestore();
    });

    test('waits for a branch never looked up instead of drawing it and reloading', async () => {
      // A cold cache (e.g. after a runner restart): no answer for the branch yet.
      mocks.listBranchRefs.mockReturnValueOnce(
        okAsync([{ ref: 'refs/heads/feat/done', tip: 'd1' }]),
      );
      let known: ReturnType<typeof pr> | undefined;
      mocks.getCachedPR.mockReturnValue(undefined);
      mocks.getLastKnownPR.mockImplementation(() => known);
      mocks.schedulePRLookup.mockImplementationOnce(
        async (opts: { onUpdate?: (p: unknown) => void }) => {
          await new Promise((resolve) => setTimeout(resolve, 10)); // gh answers
          known = pr(7, 'MERGED');
          opts.onUpdate?.(known);
        },
      );
      const emit = vi.spyOn(wsBroker, 'emitToUser').mockImplementation(() => {});

      await makeApp().request('/api/git/project/p1/graph-log?hideMerged=true');

      expect(excludedRefs()).toEqual(['refs/heads/feat/done']);
      expect(emit).not.toHaveBeenCalled(); // answered filtered: nothing to reload
      emit.mockRestore();
    });

    test('does not look up a branch whose PR answer is still fresh', async () => {
      mocks.listBranchRefs.mockReturnValueOnce(
        okAsync([{ ref: 'refs/heads/feat/done', tip: 'd1' }]),
      );
      mocks.getCachedPR.mockReturnValue(pr(7, 'MERGED'));
      mocks.getLastKnownPR.mockReturnValue(pr(7, 'MERGED'));

      await makeApp().request('/api/git/project/p1/graph-log?hideMerged=true');
      expect(mocks.schedulePRLookup).not.toHaveBeenCalled();
      expect(excludedRefs()).toEqual(['refs/heads/feat/done']);
    });
  });

  test('GET /api/git/project/:projectId/graph-log does not list refs unless hideMerged is set', async () => {
    const app = makeApp();

    await app.request('/api/git/project/p1/graph-log');
    expect(mocks.listBranchRefs).not.toHaveBeenCalled();
  });

  test('GET /api/git/project/:projectId/reflog-events returns rebase events', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/reflog-events');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events[0]).toMatchObject({
      kind: 'rebase',
      branch: 'feature',
      onto: 'main',
      finishHash: 'def222',
    });
    expect(mocks.getRebaseReflogEvents).toHaveBeenCalledWith('/tmp/repo');
  });

  test('GET /api/git/:threadId/graph-log uses thread cwd and defaults to all refs', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/graph-log');
    expect(res.status).toBe(200);
    expect(mocks.getGraphLog).toHaveBeenCalledWith('/wt/thread', {
      limit: 51,
      skip: 0,
      all: true,
      excludeRefs: [],
    });
  });

  // Regression: answers are kept per path, so each worktree asked GitHub again.
  test("a thread's graph asks for PRs in the project's checkout, not in its worktree", async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'main',
    });
    mocks.listBranchRefs.mockReturnValueOnce(okAsync([{ ref: 'refs/heads/feat/x', tip: 'x1' }]));

    await makeApp().request('/api/git/t1/graph-log?hideMerged=true');
    expect(getCachedPR).toHaveBeenCalledWith('/tmp/repo', 'feat/x');
    expect(getCachedPR).not.toHaveBeenCalledWith('/wt/thread', expect.anything());
    expect(schedulePRLookup).toHaveBeenCalledWith(
      expect.objectContaining({ projectPath: '/tmp/repo', branch: 'feat/x' }),
    );
  });

  test('GET /api/git/:threadId/reflog-events uses thread cwd', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/reflog-events');
    expect(res.status).toBe(200);
    expect((await res.json()).events).toHaveLength(1);
    expect(mocks.getRebaseReflogEvents).toHaveBeenCalledWith('/wt/thread');
  });

  test('GET /api/git/:threadId/graph-log returns error when git log fails', async () => {
    mocks.getGraphLog.mockReturnValueOnce(errAsync(badRequest('not a git repo')));
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
      baseBranch: 'main',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/graph-log');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('not a git repo');
  });

  test('GET /api/git/project/:projectId/stash/list returns stash entries', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stash/list');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ index: 0, message: 'wip' }],
    });
    expect(mocks.stashList).toHaveBeenCalledWith('/tmp/repo');
  });

  test('POST /api/git/project/:projectId/stash saves working tree', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stash', {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      output: 'Saved working directory',
    });
    expect(mocks.stash).toHaveBeenCalledWith('/tmp/repo');
  });

  test('GET /api/git/project/:projectId/stash/0/diff requires path query', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stash/0/diff');
    expect(res.status).toBe(400);
    expect(mocks.stashFileDiff).not.toHaveBeenCalled();
  });

  test('GET /api/git/project/:projectId/stash/0/diff returns file diff', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/stash/0/diff?path=src/a.ts');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ diff: 'diff --git a/src/a.ts' });
    expect(mocks.stashFileDiff).toHaveBeenCalledWith('/tmp/repo', 'stash@{0}', 'src/a.ts');
  });

  test('POST /api/git/:threadId/stash saves via git-service', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stash', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      output: 'thread stash saved',
    });
    expect(mocks.gitServiceStash).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread');
  });

  test('POST /api/git/:threadId/stash/pop applies latest stash', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stash/pop', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'popped stash@{0}' });
    expect(mocks.gitServicePopStash).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread');
  });

  test('POST /api/git/:threadId/stash/drop/:stashIndex drops stash entry', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stash/drop/0', {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: 'dropped stash@{0}' });
    expect(mocks.gitServiceDropStash).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread', 0);
    // Through the recorded, undoable wrapper.
    expect(destructiveCalls.at(-1)).toEqual({
      action: 'stash-drop',
      target: { userId: 'user-1', threadId: 't1', cwd: '/wt/thread', projectId: 'p1' },
      arg: 0,
    });
  });

  test('POST /api/git/:threadId/revert discards through the undoable wrapper', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const res = await makeApp().request('/api/git/t1/revert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['src/a.ts'] }),
    });
    expect(res.status).toBe(200);
    expect(destructiveCalls.at(-1)).toMatchObject({ action: 'discard', arg: ['src/a.ts'] });
    expect(destructiveMocks.revert).toHaveBeenCalledWith('t1', 'user-1', '/wt/thread', [
      'src/a.ts',
    ]);
  });

  test('POST /api/git/:threadId/reset-hard resets through the undoable wrapper', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const res = await makeApp().request('/api/git/t1/reset-hard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hash: 'abcdef1' }),
    });
    expect(res.status).toBe(200);
    expect(destructiveCalls.at(-1)).toMatchObject({ action: 'reset-hard', arg: 'abcdef1' });
    expect(destructiveMocks.resetHard).toHaveBeenCalledWith(
      't1',
      'user-1',
      '/wt/thread',
      'abcdef1',
    );
  });

  test('GET /api/git/:threadId/stash/list returns entries for thread cwd', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stash/list');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      entries: [{ index: 0, message: 'wip' }],
    });
    expect(mocks.stashList).toHaveBeenCalledWith('/wt/thread');
  });

  test('GET /api/git/:threadId/stash/:stashIndex/diff requires path query', async () => {
    mocks.getThread.mockResolvedValue({
      id: 't1',
      isScratch: false,
      userId: 'user-1',
      projectId: 'p1',
      worktreePath: '/wt/thread',
    });
    const app = makeApp();

    const res = await app.request('/api/git/t1/stash/0/diff');
    expect(res.status).toBe(400);
    expect(mocks.stashFileDiff).not.toHaveBeenCalled();
  });

  test('POST /api/git/project/:projectId/workflow allows commit action', async () => {
    const app = makeApp();

    const res = await app.request('/api/git/project/p1/workflow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'commit', message: 'project scope' }),
    });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ workflowId: 'wf-test-1' });
    expect(mocks.executeWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        contextId: 'p1',
        projectId: 'p1',
        action: 'commit',
      }),
    );
  });
});
