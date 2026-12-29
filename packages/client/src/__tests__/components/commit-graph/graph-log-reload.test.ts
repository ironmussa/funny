import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { GIT_SAFETY_POLL_MS } from '@/hooks/use-git-safety-poll';

import { installTestDataLayer } from '../../helpers/data-layer-harness';

const HISTORY_LENGTH = 400;
const getGitGraphLog = vi.fn();
const actualApi = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualApi,
  gitApi: { ...actualApi.gitApi, getGitGraphLog },
}));
const actualActions = { ...(await import('@/data/git/actions')) };
mock.module('@/data/git/actions', () => ({ ...actualActions, fetchForThread: vi.fn() }));

const { useCommitGraphLog } = await import('@/components/commit-graph/use-commit-graph-log');
const { useGraphFilters } = await import('@/components/commit-graph/use-graph-filters');

function entry(index: number): GraphEntry {
  return {
    hash: `c${index}`,
    shortHash: `c${index}`,
    author: 'Ada',
    authorEmail: 'ada@example.com',
    authoredAt: 1,
    committer: 'Ada',
    committerEmail: 'ada@example.com',
    committedAt: '2026-01-01T00:00:00.000Z',
    message: `commit ${index}`,
    body: '',
    parentHashes: [],
    refs: [],
    headBranch: null,
  };
}

const settle = (ms = 0) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

/** The `limit` and `skip` of every request so far. */
const asked = () => getGitGraphLog.mock.calls.map((call) => ({ limit: call[1], skip: call[3] }));

/** The graph of `t1` once `pages` more pages were loaded by scrolling. */
async function showHistory(pages: number) {
  const view = renderHook(
    ({ threadId, repositoryKey }) => {
      const filters = useGraphFilters();
      return useCommitGraphLog({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: threadId,
        projectModeId: null,
        contextProjectId: 'p1',
        repositoryKey,
        filters,
        onContextReset: () => {},
      });
    },
    { initialProps: { threadId: 't1', repositoryKey: 'project:p1' } },
  );
  await settle();
  for (let page = 0; page < pages; page++) {
    act(() => view.result.current.loadMore());
    await settle();
  }
  getGitGraphLog.mockClear();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  installTestDataLayer();
  getGitGraphLog.mockImplementation((_id: string, limit: number, _scope: string, skip: number) => {
    const count = Math.max(0, Math.min(limit, HISTORY_LENGTH - skip));
    return okAsync({
      entries: Array.from({ length: count }, (_, i) => entry(skip + i)),
      hasMore: skip + limit < HISTORY_LENGTH,
      unpushedHashes: [],
      unpulledHashes: [],
      followed: false,
    });
  });
});
afterEach(() => vi.useRealTimers());

// Regression: every reload went back to the first 80 commits, so a list scrolled
// further down lost its end and asked for the next page again at once.
describe('reloading a graph with more than one page loaded', () => {
  test('a refresh asks once for every commit already loaded, and keeps them all', async () => {
    const { result } = await showHistory(1);
    expect(result.current.entries).toHaveLength(160);
    act(() => result.current.refreshLog());
    await settle();
    expect(asked()).toEqual([{ limit: 160, skip: 0 }]);
    expect(result.current.entries).toHaveLength(160);
  });

  test('it never asks for more than the runner answers in one page', async () => {
    const { result } = await showHistory(3);
    act(() => result.current.refreshLog());
    await settle();
    expect(asked()).toEqual([{ limit: 200, skip: 0 }]);
    // The next page continues where the reload ended.
    act(() => result.current.loadMore());
    await settle();
    expect(asked().at(-1)).toEqual({ limit: 80, skip: 200 });
  });

  test('another thread of the repository keeps the depth; another repository starts over', async () => {
    const { result, rerender } = await showHistory(1);
    rerender({ threadId: 't2', repositoryKey: 'project:p1' });
    await settle();
    expect(asked()).toEqual([{ limit: 160, skip: 0 }]);
    expect(result.current.entries).toHaveLength(160);

    getGitGraphLog.mockClear();
    rerender({ threadId: 't3', repositoryKey: 'thread:t3' });
    await settle();
    expect(asked()).toEqual([{ limit: 80, skip: 0 }]);
  });

  // Regression: for one render the new project had the old project's commits, and
  // GitHub was asked about them in the wrong repository.
  test('another repository never shows the commits of the one before', async () => {
    const shown: Array<{ repositoryKey: string; commits: number; loading: boolean }> = [];
    const { rerender } = renderHook(
      ({ repositoryKey }) => {
        const filters = useGraphFilters();
        const log = useCommitGraphLog({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: `thread-of-${repositoryKey}`,
          projectModeId: null,
          contextProjectId: repositoryKey,
          repositoryKey,
          filters,
          onContextReset: () => {},
        });
        shown.push({ repositoryKey, commits: log.entries.length, loading: log.logLoading });
        return log;
      },
      { initialProps: { repositoryKey: 'p1' } },
    );
    await settle();
    expect(shown.at(-1)?.commits).toBe(80);

    getGitGraphLog.mockReturnValue(new Promise(() => {}));
    rerender({ repositoryKey: 'p2' });
    await settle();
    const ofSecond = shown.filter((render) => render.repositoryKey === 'p2');
    expect(ofSecond.length).toBeGreaterThan(0);
    // Empty and loading, so the graph does not say there are no commits.
    expect(ofSecond.filter((render) => render.commits > 0 || !render.loading)).toEqual([]);
  });

  test.each([
    { pages: 1, reloads: 1 },
    // Past the runner's cap a reload would shorten the list: the poll leaves it.
    { pages: 2, reloads: 0 },
  ])('the safety poll with $pages more pages reloads $reloads times', async (c) => {
    await showHistory(c.pages);
    await settle(GIT_SAFETY_POLL_MS);
    await settle(5_000);
    expect(getGitGraphLog).toHaveBeenCalledTimes(c.reloads);
  });
});
