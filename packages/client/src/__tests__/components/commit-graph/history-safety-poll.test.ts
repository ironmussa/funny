import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { GIT_SAFETY_POLL_MS } from '@/hooks/use-git-safety-poll';

import { installTestDataLayer } from '../../helpers/data-layer-harness';

const getGitGraphLog = vi.fn();
const fetchForThread = vi.fn();
const actualApi = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualApi,
  gitApi: { ...actualApi.gitApi, getGitGraphLog },
}));
const actualActions = { ...(await import('@/data/git/actions')) };
mock.module('@/data/git/actions', () => ({ ...actualActions, fetchForThread }));

const { useCommitGraphLog } = await import('@/components/commit-graph/use-commit-graph-log');
const { useGraphFilters } = await import('@/components/commit-graph/use-graph-filters');

function showHistory(followed: boolean | undefined) {
  getGitGraphLog.mockReturnValue(okAsync({ entries: [], hasMore: false, followed }));
  return renderHook(() => {
    const filters = useGraphFilters();
    return useCommitGraphLog({
      visible: true,
      hasGitContext: true,
      effectiveThreadId: 't1',
      projectModeId: null,
      contextProjectId: 'p1',
      repositoryKey: 'p1',
      filters,
      onContextReset: () => {},
    });
  });
}

/** Lets promises settle and the refresh's debounce run, short of a poll. */
const settle = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => vi.useRealTimers());

describe('History when the runner does not follow the repository', () => {
  test('the poll reads the status and loads the first page again', async () => {
    showHistory(false);
    await settle(0);
    expect(getGitGraphLog).toHaveBeenCalledTimes(1);

    await settle(GIT_SAFETY_POLL_MS);
    await settle(5_000);
    expect(fetchForThread).toHaveBeenCalledWith('t1');
    expect(getGitGraphLog).toHaveBeenCalledTimes(2);
  });

  test.each([true, undefined])(
    'with followed: %p the poll reads the status only',
    async (followed) => {
      showHistory(followed);
      await settle(0);
      await settle(GIT_SAFETY_POLL_MS);
      await settle(5_000);
      expect(fetchForThread).toHaveBeenCalledTimes(1);
      expect(getGitGraphLog).toHaveBeenCalledTimes(1);
    },
  );
});
