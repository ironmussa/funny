import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { waitFor } from '@funny/test-kit';
import { ResultAsync, okAsync } from 'neverthrow';

const mocks = (() => ({
  fetchRemote: vi.fn(),
  gitRead: vi.fn(),
  invalidateStatusCache: vi.fn(),
  getThread: vi.fn(),
}))();

const actualGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => {
  const actual = actualGit;
  return {
    ...actual,
    fetchRemote: mocks.fetchRemote,
    gitRead: mocks.gitRead,
    invalidateStatusCache: mocks.invalidateStatusCache,
  };
});

mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
}));

mock.module('../../lib/telemetry.js', () => ({
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../lib/logger.js', () => ({
  log: { warn: vi.fn() },
}));

import { gitRuntimeService, gitStatusCache } from '../../services/git-runtime-service.js';

// Background fetches skip a folder that does not exist, so they need a real one.
const REPO = process.cwd();

describe('git-runtime-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gitStatusCache.clear();
    gitRuntimeService.clearFetchStateForTests();
    mocks.fetchRemote.mockReturnValue(okAsync(true));
    mocks.getThread.mockResolvedValue({ id: 't1', projectId: 'p1' });
    mocks.gitRead.mockResolvedValue({ exitCode: 0, stdout: 'aaa refs/remotes/origin/main\n' });
  });

  async function runBackgroundFetch() {
    const onFetched = vi.fn();
    gitStatusCache.set('p1', { data: { statuses: [] }, ts: Date.now() });
    const scheduled = gitRuntimeService.scheduleBackgroundFetch({
      projectId: 'p1',
      projectPath: REPO,
      onFetched,
    });
    expect(scheduled).toBe(true);
    await waitFor(() => expect(mocks.gitRead).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    return onFetched;
  }

  test('background fetch that moves no remote ref keeps caches and skips onFetched', async () => {
    const onFetched = await runBackgroundFetch();

    expect(onFetched).not.toHaveBeenCalled();
    expect(gitStatusCache.has('p1')).toBe(true);
    expect(mocks.invalidateStatusCache).not.toHaveBeenCalled();
  });

  test('background fetch that moves a remote ref invalidates caches and calls onFetched', async () => {
    mocks.gitRead
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'aaa refs/remotes/origin/main\n' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'bbb refs/remotes/origin/main\n' });

    const onFetched = await runBackgroundFetch();

    expect(onFetched).toHaveBeenCalledTimes(1);
    expect(gitStatusCache.has('p1')).toBe(false);
    expect(mocks.invalidateStatusCache).toHaveBeenCalledWith(REPO);
  });

  test('background fetch treats an unreadable ref snapshot as changed', async () => {
    mocks.gitRead.mockResolvedValue({ exitCode: 128, stdout: '' });

    const onFetched = await runBackgroundFetch();

    expect(onFetched).toHaveBeenCalledTimes(1);
    expect(gitStatusCache.has('p1')).toBe(false);
  });

  test('dedupes background fetches by repository path while one is in flight', async () => {
    let resolveFetch!: (value: boolean) => void;
    const pendingFetch = new Promise<boolean>((resolve) => {
      resolveFetch = resolve;
    });
    mocks.fetchRemote.mockReturnValue(ResultAsync.fromPromise(pendingFetch, String));

    const first = gitRuntimeService.scheduleBackgroundFetch({
      projectId: 'p1',
      projectPath: REPO,
    });
    const second = gitRuntimeService.scheduleBackgroundFetch({
      projectId: 'p1',
      projectPath: REPO,
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    await waitFor(() => expect(mocks.fetchRemote).toHaveBeenCalledTimes(1));

    resolveFetch(true);
  });

  test('background fetch skips a project whose folder no longer exists', () => {
    const scheduled = gitRuntimeService.scheduleBackgroundFetch({
      projectId: 'p1',
      projectPath: `${REPO}/funny-missing-project-folder`,
    });

    expect(scheduled).toBe(false);
    expect(mocks.fetchRemote).not.toHaveBeenCalled();
    expect(mocks.gitRead).not.toHaveBeenCalled();
  });

  test('explicit project fetch invalidates project and cwd status caches', async () => {
    gitStatusCache.set('p1', { data: { statuses: [] }, ts: Date.now() });

    const result = await gitRuntimeService.fetchProject('p1', { cwd: '/repo' });

    expect(result.isOk()).toBe(true);
    expect(mocks.fetchRemote).toHaveBeenCalledWith('/repo', undefined);
    expect(gitStatusCache.has('p1')).toBe(false);
    expect(mocks.invalidateStatusCache).toHaveBeenCalledWith('/repo');
  });

  test('explicit thread fetch invalidates the owning project cache and cwd status cache', async () => {
    gitStatusCache.set('p1', { data: { statuses: [] }, ts: Date.now() });

    const result = await gitRuntimeService.fetchThread('t1', { cwd: '/worktree' });

    expect(result.isOk()).toBe(true);
    expect(mocks.fetchRemote).toHaveBeenCalledWith('/worktree', undefined);
    expect(mocks.getThread).toHaveBeenCalledWith('t1');
    expect(gitStatusCache.has('p1')).toBe(false);
    expect(mocks.invalidateStatusCache).toHaveBeenCalledWith('/worktree');
  });
});
