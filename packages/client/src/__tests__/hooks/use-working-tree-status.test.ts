import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { renderHook } from '@testing-library/react';

import { useWorkingTreeStatus } from '@/hooks/use-working-tree-status';
import { notifyGitHistoryChanged } from '@/lib/git-history-invalidation';

const { useOpenThreadGitStatusMock, fetchForThread, fetchProjectStatus, storeState } = (() => {
  const statusByProject: Record<string, unknown> = {};
  const storeState = {
    statusByProject,
    fetchForThread: vi.fn(),
    fetchProjectStatus: vi.fn(),
  };
  return {
    useOpenThreadGitStatusMock: vi.fn(),
    fetchForThread: storeState.fetchForThread,
    fetchProjectStatus: storeState.fetchProjectStatus,
    storeState,
  };
})();

mock.module('@/data/git-status/hooks', () => ({
  useOpenThreadGitStatus: useOpenThreadGitStatusMock,
  useProjectGitStatus: (projectId: string | null | undefined) =>
    projectId ? storeState.statusByProject[projectId] : undefined,
}));
mock.module('@/data/git-status/actions', () => ({
  fetchForThread: storeState.fetchForThread,
  fetchProjectStatus: storeState.fetchProjectStatus,
}));

beforeEach(() => {
  vi.clearAllMocks();
  storeState.statusByProject = {};
  useOpenThreadGitStatusMock.mockReturnValue(undefined);
});

describe('useWorkingTreeStatus', () => {
  test('thread with line changes is dirty and triggers a thread fetch', () => {
    useOpenThreadGitStatusMock.mockReturnValue({
      state: 'dirty',
      linesAdded: 3,
      linesDeleted: 0,
      dirtyFileCount: 1,
    });
    const { result } = renderHook(() => useWorkingTreeStatus('t1', null, true));
    expect(result.current.dirty).toBe(true);
    expect(result.current.status).toMatchObject({ linesAdded: 3 });
    expect(fetchForThread).toHaveBeenCalledWith('t1', false);
    expect(fetchProjectStatus).not.toHaveBeenCalled();
  });

  test('clean project working tree is not dirty', () => {
    storeState.statusByProject = {
      p1: { state: 'clean', linesAdded: 0, linesDeleted: 0, dirtyFileCount: 0 },
    };
    const { result } = renderHook(() => useWorkingTreeStatus(undefined, 'p1', true));
    expect(result.current.dirty).toBe(false);
    expect(fetchProjectStatus).toHaveBeenCalledWith('p1', false);
  });

  test('project dirty by untracked-file count alone (no line stats) is still dirty', () => {
    storeState.statusByProject = {
      p1: { state: 'dirty', linesAdded: 0, linesDeleted: 0, dirtyFileCount: 2 },
    };
    const { result } = renderHook(() => useWorkingTreeStatus(undefined, 'p1', true));
    expect(result.current.dirty).toBe(true);
  });

  test('disabled does not fetch', () => {
    renderHook(() => useWorkingTreeStatus('t1', null, false));
    expect(fetchForThread).not.toHaveBeenCalled();
    expect(fetchProjectStatus).not.toHaveBeenCalled();
  });

  test('a history change refetches it, at once or on the next reveal', () => {
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useWorkingTreeStatus(undefined, 'p1', enabled),
      { initialProps: { enabled: true } },
    );
    notifyGitHistoryChanged('p1');
    expect(fetchProjectStatus).toHaveBeenLastCalledWith('p1', true);

    rerender({ enabled: false });
    fetchProjectStatus.mockClear();
    notifyGitHistoryChanged('p1');
    expect(fetchProjectStatus).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(fetchProjectStatus).toHaveBeenCalledWith('p1', true);
  });
});
