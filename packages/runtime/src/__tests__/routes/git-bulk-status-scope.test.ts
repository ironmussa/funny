import { afterAll, beforeAll, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { GitStatusInfo } from '@funny/shared';
import { Hono } from 'hono';
import { ok, okAsync } from 'neverthrow';

const mocks = (() => ({
  listThreads: vi.fn(),
  getStatusSummary: vi.fn(),
  getCommittedBranchSummary: vi.fn(),
  getCurrentBranch: vi.fn(),
  requireProject: vi.fn(),
}))();

const actualFunnyCoreGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => {
  const actual = actualFunnyCoreGit;
  return {
    ...actual,
    getStatusSummary: mocks.getStatusSummary,
    getCommittedBranchSummary: mocks.getCommittedBranchSummary,
    getCurrentBranch: mocks.getCurrentBranch,
  };
});

mock.module('../../services/thread-manager.js', () => ({ listThreads: mocks.listThreads }));
mock.module('../../services/git-service.js', () => ({ resolveIdentity: vi.fn(async () => null) }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: vi.fn() } }));
const startSpan = vi.fn((_name: string) => ({ end: vi.fn() }));
mock.module('../../lib/telemetry.js', () => ({ startSpan }));
mock.module('../../middleware/tracing.js', () => ({
  requestSpan: vi.fn(() => ({ end: vi.fn(), traceId: 't', spanId: 's' })),
}));
mock.module('../../utils/route-helpers.js', () => ({
  requireProject: mocks.requireProject,
  requireCallerProject: (_c: unknown, projectId: string) => mocks.requireProject(projectId),
  requireThread: vi.fn(),
  steerFromContext: vi.fn(),
  isSteerGrantFor: vi.fn(),
}));
const actualRoutesGitHelpers = { ...(await import('../../routes/git/helpers.js')) };
mock.module('../../routes/git/helpers.js', () => {
  const actual = actualRoutesGitHelpers;
  return {
    ...actual,
    getCachedPR: vi.fn(() => null),
    getListedPR: vi.fn(() => null),
    scheduleBackgroundFetch: vi.fn(() => false),
    schedulePRLookup: vi.fn(),
  };
});

import { statusRoutes } from '../../routes/git/status.js';
import { gitStatusCache } from '../../services/git-runtime-service.js';
import type { HonoEnv } from '../../types/hono-env.js';

/** An existing folder: a project whose folder is missing gets no git work. */
const REPO = process.cwd();

const SUMMARY = {
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: false,
  isMergedIntoBase: false,
  linesAdded: 0,
  linesDeleted: 0,
};

function thread(id: string, extra: Record<string, unknown> = {}) {
  return { id, projectId: 'p1', mode: 'local', branch: 'master', baseBranch: 'master', ...extra };
}

const app = new Hono<HonoEnv>();
app.use('*', async (c, next) => {
  c.set('userId', 'u1');
  await next();
});
app.route('/', statusRoutes);

async function statusIds(url: string): Promise<string[]> {
  const res = await app.request(url);
  expect(res.status).toBe(200);
  const body: { statuses: Array<{ threadId: string }> } = await res.json();
  return body.statuses.map((s) => s.threadId).sort();
}

describe('GET /status bulk thread scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gitStatusCache.clear();
    mocks.requireProject.mockResolvedValue(ok({ id: 'p1', path: REPO }));
    mocks.listThreads.mockResolvedValue({
      threads: [
        thread('a'),
        thread('b'),
        // A worktree's status is only computed when its folder exists.
        thread('wt', { mode: 'worktree', worktreePath: process.cwd(), branch: 'feat' }),
        thread('bg', { branch: 'other' }),
      ],
    });
    mocks.getCurrentBranch.mockReturnValue(okAsync('master'));
    mocks.getStatusSummary.mockReturnValue(okAsync(SUMMARY));
    mocks.getCommittedBranchSummary.mockReturnValue(okAsync(SUMMARY));
  });

  test('without threadIds computes every thread of the project', async () => {
    expect(await statusIds('/status?projectId=p1')).toEqual(['a', 'b', 'bg', 'wt']);
    expect(mocks.getCommittedBranchSummary).toHaveBeenCalledTimes(1);
  });

  test('with threadIds computes only those threads', async () => {
    expect(await statusIds('/status?projectId=p1&threadIds=a,b')).toEqual(['a', 'b']);
    // The worktree and the off-branch thread were not requested: no git work for them.
    expect(mocks.getStatusSummary).toHaveBeenCalledTimes(1);
    expect(mocks.getStatusSummary).toHaveBeenCalledWith(REPO, 'master', REPO, {
      onChanged: expect.any(Function),
    });
    expect(mocks.getCommittedBranchSummary).not.toHaveBeenCalled();
  });

  test('a cached scoped response is not served for a different scope', async () => {
    await statusIds('/status?projectId=p1&threadIds=a');
    expect(await statusIds('/status?projectId=p1')).toEqual(['a', 'b', 'bg', 'wt']);
    expect(await statusIds('/status?projectId=p1&threadIds=a')).toEqual(['a']);
  });

  test('a worktree removed from disk is listed as missing without running git', async () => {
    const gone = `${process.cwd()}/funny-missing-worktree`;
    mocks.listThreads.mockResolvedValue({
      threads: [thread('gone', { mode: 'worktree', worktreePath: gone, branch: 'feat' })],
    });
    const res = await app.request('/status?projectId=p1');
    const body: { statuses: Array<Record<string, unknown>> } = await res.json();
    expect(body.statuses).toEqual([
      expect.objectContaining({ threadId: 'gone', worktreeMissing: true, linesAdded: 0 }),
    ]);
    expect(mocks.getStatusSummary).not.toHaveBeenCalled();
  });

  test('a project folder removed from disk answers no statuses without running git or gh', async () => {
    const helpers = await import('../../routes/git/helpers.js');
    mocks.requireProject.mockResolvedValue(
      ok({ id: 'p1', path: `${process.cwd()}/funny-missing-project` }),
    );
    expect(await statusIds('/status?projectId=p1')).toEqual([]);
    expect(mocks.listThreads).not.toHaveBeenCalled();
    expect(mocks.getCurrentBranch).not.toHaveBeenCalled();
    expect(mocks.getCommittedBranchSummary).not.toHaveBeenCalled();
    expect(helpers.scheduleBackgroundFetch).not.toHaveBeenCalled();
    expect(helpers.schedulePRLookup).not.toHaveBeenCalled();
  });

  test("a sandbox thread is left out: the project checkout is not the sandbox's", async () => {
    mocks.listThreads.mockResolvedValue({
      threads: [thread('a'), thread('box', { runtime: 'sandbox', branch: null })],
    });
    expect(await statusIds('/status?projectId=p1')).toEqual(['a']);
    expect(await statusIds('/status?projectId=p1&threadIds=box')).toEqual([]);
  });
});

describe('GET /status of two local threads on the checked-out branch', () => {
  const repo = mkdtempSync(join(tmpdir(), 'bulk-status-bases-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const commit = (file: string, lines: number) => {
    writeFileSync(join(repo, file), 'line\n'.repeat(lines));
    git('add', '-A');
    git('commit', '-q', '-m', file);
  };
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  // Regression: both got the comparison with the first thread's base.
  test('compares each with its own base, and both have the same changes', async () => {
    git('init', '-q', '-b', 'old');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test');
    commit('first', 1);
    git('checkout', '-q', '-b', 'new');
    commit('second', 5);
    git('checkout', '-q', '-b', 'work');
    commit('third', 7);
    writeFileSync(join(repo, 'first'), 'line\nline\n');

    vi.clearAllMocks();
    gitStatusCache.clear();
    mocks.requireProject.mockResolvedValue(ok({ id: 'p1', path: repo }));
    mocks.getCurrentBranch.mockReturnValue(okAsync('work'));
    mocks.getStatusSummary.mockImplementation(actualFunnyCoreGit.getStatusSummary);
    mocks.getCommittedBranchSummary.mockImplementation(
      actualFunnyCoreGit.getCommittedBranchSummary,
    );
    mocks.listThreads.mockResolvedValue({
      threads: [
        thread('far', { branch: 'work', baseBranch: 'old' }),
        thread('near', { branch: 'work', baseBranch: 'new' }),
      ],
    });
    const res = await app.request('/status?projectId=p1');
    const body: { statuses: GitStatusInfo[] } = await res.json();
    const [far, near] = ['far', 'near'].map((id) => body.statuses.find((s) => s.threadId === id));
    const uncommitted = { linesAdded: 1, linesDeleted: 0 };
    expect(far).toMatchObject({
      unpushedCommitCount: 2,
      uncommitted,
      againstBase: { linesAdded: 12, linesDeleted: 0 },
      // The fields earlier clients read.
      dirtyFileCount: 1,
      ...uncommitted,
    });
    expect(near).toMatchObject({
      unpushedCommitCount: 1,
      uncommitted,
      againstBase: { linesAdded: 7, linesDeleted: 0 },
    });
  });
});

describe('GET /status keeps the committed summaries of branches that did not move', () => {
  const repo = mkdtempSync(join(tmpdir(), 'bulk-status-reuse-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  /** A commit on a branch that is not checked out. */
  const commitOn = (branch: string) => {
    const commit = git('commit-tree', '-p', branch, '-m', 'more', `${branch}^{tree}`);
    git('update-ref', `refs/heads/${branch}`, commit.toString().trim());
  };

  beforeAll(() => {
    git('init', '-q', '-b', 'master');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    for (const branch of ['one', 'two', 'three']) git('branch', branch);
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  /** The `base..branch` pairs one request computes, and the spans it records for them. */
  async function computedByRequest(url = '/status?projectId=p1') {
    vi.clearAllMocks();
    gitStatusCache.clear();
    const ids = await statusIds(url);
    const pairs = mocks.getCommittedBranchSummary.mock.calls.map(
      ([, base, branch]) => `${base}..${branch}`,
    );
    const spans = startSpan.mock.calls.filter(([name]) => name === 'git.committed_branch_summary');
    return { ids, pairs: pairs.sort(), spans: spans.length };
  }

  test('a commit on one branch computes that branch and the ones based on it', async () => {
    mocks.requireProject.mockResolvedValue(ok({ id: 'p1', path: repo }));
    mocks.getCurrentBranch.mockReturnValue(okAsync('master'));
    mocks.getCommittedBranchSummary.mockReturnValue(okAsync(SUMMARY));
    mocks.listThreads.mockResolvedValue({
      threads: [
        thread('t1', { branch: 'one' }),
        thread('t2', { branch: 'two' }),
        thread('t3', { branch: 'three', baseBranch: 'two' }),
      ],
    });
    const ids = ['t1', 't2', 't3'];

    expect(await computedByRequest()).toEqual({
      ids,
      pairs: ['master..one', 'master..two', 'two..three'],
      spans: 3,
    });
    expect(await computedByRequest()).toEqual({ ids, pairs: [], spans: 0 });

    commitOn('two');
    expect(await computedByRequest()).toEqual({
      ids,
      pairs: ['master..two', 'two..three'],
      spans: 2,
    });
  });
});
