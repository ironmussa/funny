import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { ok } from 'neverthrow';

const { gitApi, refreshThread, refreshLoadedThreadLists } = (() => ({
  gitApi: { startWorkflow: vi.fn(), projectStartWorkflow: vi.fn() },
  refreshThread: vi.fn(),
  refreshLoadedThreadLists: vi.fn(),
}))();

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key),
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));
mock.module('@/lib/api/git', () => ({ gitApi }));
mock.module('@/lib/api/projects', () => ({ projectsApi: { listBranches: vi.fn() } }));
mock.module('@/stores/draft-store', () => ({
  useDraftStore: () => ({ clearCommitDraft: vi.fn() }),
}));
mock.module('@/stores/thread-store', () => ({
  useThreadStore: {
    getState: () => ({ refreshThread, refreshLoadedThreadLists }),
  },
}));

import { useCommitWorkflow } from '@/hooks/use-commit-workflow';
import { useCommitProgressStore } from '@/stores/commit-progress-store';

function args(threadId: string) {
  return {
    hasGitContext: true,
    effectiveThreadId: threadId,
    projectModeId: null,
    threadProjectId: 'p1',
    selectedProjectId: 'p1',
    summaries: [],
    checkedFiles: new Set<string>(),
    commitTitle: '',
    commitBody: '',
    draftId: null,
    setCommitTitle: vi.fn(),
    setCommitBody: vi.fn(),
    baseBranch: 'main',
    threadBranch: 'feature',
    currentBranch: 'feature',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useCommitProgressStore.setState({ activeCommits: {}, settled: {}, failedWorkflow: null });
  gitApi.startWorkflow.mockResolvedValue(ok({ workflowId: 'wf-1' }));
});

describe('useCommitWorkflow', () => {
  test('switching away from a thread mid-workflow is not taken for the workflow ending', () => {
    useCommitProgressStore.getState().startCommit('t1', 'Merging', [], 'merge', 'wf-1');
    const { result, rerender } = renderHook((p: ReturnType<typeof args>) => useCommitWorkflow(p), {
      initialProps: args('t1'),
    });

    rerender(args('t2'));

    // A "finished" here closed the review pane on a clean thread and refreshed
    // every loaded thread.
    expect(result.current.justCompletedWorkflowRef.current).toBe(false);
    expect(refreshLoadedThreadLists).not.toHaveBeenCalled();
  });

  test('a workflow that fails before it starts frees the buttons', async () => {
    const { result } = renderHook(() => useCommitWorkflow(args('t1')));
    await act(async () => {
      await result.current.handlePushOnly();
    });
    expect(result.current.pushInProgress).toBe(true);

    // The runner reports `failed` without ever sending `started`.
    act(() => useCommitProgressStore.getState().finishCommit('t1', 'wf-1', 'push'));

    expect(result.current.pushInProgress).toBe(false);
    expect(result.current.justCompletedWorkflowRef.current).toBe(true);
  });

  test('a workflow ending clears the flags and counts, once', async () => {
    const { result } = renderHook(() => useCommitWorkflow(args('t1')));
    const before = result.current.workflowsEnded;
    await act(async () => {
      await result.current.handlePushOnly();
    });
    act(() => useCommitProgressStore.getState().startCommit('t1', 'Pushing', [], 'push', 'wf-1'));
    act(() => useCommitProgressStore.getState().finishCommit('t1', 'wf-1'));

    expect(result.current.pushInProgress).toBe(false);
    // The review pane looks again whether it can close (`useAutoCloseAfterWorkflow`).
    expect(result.current.workflowsEnded).toBe(before + 1);
  });

  test('a workflow stopped by a conflict shows it, and another thread does not', () => {
    const { result, rerender } = renderHook((p: ReturnType<typeof args>) => useCommitWorkflow(p), {
      initialProps: args('t1'),
    });
    const step = { id: 'merge', label: 'Merge', status: 'failed' as const };
    const steps = [{ ...step, error: 'CONFLICT (content): Merge conflict in a.ts' }];
    act(() => useCommitProgressStore.getState().startCommit('t2', 'Merge', steps, 'merge', 'w2'));
    expect(result.current.hasRebaseConflict).toBe(false);
    act(() => useCommitProgressStore.getState().startCommit('t1', 'Merge', steps, 'merge', 'w1'));
    expect(result.current.hasRebaseConflict).toBe(true);
    rerender(args('t1'));
    expect(result.current.mergeInProgress).toBe(false);
  });

  // Its button would have merged, or published, the branch of the other thread.
  test('another thread closes the merge and pull request dialogs', () => {
    const { result, rerender } = renderHook((p: ReturnType<typeof args>) => useCommitWorkflow(p), {
      initialProps: args('t1'),
    });
    act(() => {
      result.current.setMergeDialog({ targetBranch: 'main', branches: ['main'], loading: false });
      result.current.setPrDialog({ title: 'T', body: '' });
    });
    rerender(args('t2'));
    expect(result.current.mergeDialog).toBeNull();
    expect(result.current.prDialog).toBeNull();
  });

  // Regression: in the grid it reloaded the last visited thread, not the merged one.
  test('a merge reloads the thread it merged', () => {
    renderHook(() => useCommitWorkflow(args('t1')));
    act(() => useCommitProgressStore.getState().finishCommit('t1', 'wf-1', 'merge'));

    expect(refreshThread.mock.calls).toEqual([['t1']]);
    expect(refreshLoadedThreadLists).toHaveBeenCalledTimes(1);
  });

  test('a completion marker left by the previous thread does not carry over', async () => {
    const { result, rerender } = renderHook((p: ReturnType<typeof args>) => useCommitWorkflow(p), {
      initialProps: args('t1'),
    });
    // A workflow ended on t1, which still has work, so its pane stayed open.
    act(() => useCommitProgressStore.getState().finishCommit('t1', 'wf-1', 'commit'));
    expect(result.current.justCompletedWorkflowRef.current).toBe(true);

    rerender(args('t2'));

    // Left set, it closed t2's pane as soon as t2 looked clean.
    expect(result.current.justCompletedWorkflowRef.current).toBe(false);
  });
});
