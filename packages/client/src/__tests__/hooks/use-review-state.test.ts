import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';

import { useReviewState } from '@/hooks/use-review-state';

// ── Peer-hook spies (stable across renders) ─────────────────────
const { refreshSpy, abortSpy, setDiffCacheSpy, workflow } = (() => ({
  workflow: { ended: 0, justCompleted: { current: false } },
  refreshSpy: vi.fn(),
  abortSpy: vi.fn(),
  setDiffCacheSpy: vi.fn(),
}))();

mock.module('@/hooks/use-diff-data', () => ({
  useDiffData: () => ({
    diffCache: new Map(),
    loadingDiff: null,
    loading: false,
    loadError: false,
    loadErrorMessage: null,
    truncatedInfo: { total: 0, truncated: false },
    setDiffCache: setDiffCacheSpy,
    setLoadError: vi.fn(),
    setLoadErrorMessage: vi.fn(),
    abortRef: { current: { abort: abortSpy } },
    needsRefreshRef: { current: false },
    listedPathsRef: { current: new Set<string>() },
    refresh: refreshSpy,
    refreshForContextChange: refreshSpy,
    loadDiffForFile: vi.fn(),
    requestFullDiff: vi.fn(),
  }),
}));

mock.module('@/hooks/use-commit-draft', () => ({
  useCommitDraft: () => ({
    commitTitle: '',
    commitBody: '',
    setCommitTitle: vi.fn(),
    setCommitBody: vi.fn(),
    commitTitleRef: { current: null },
    commitBodyRef: { current: null },
  }),
}));

mock.module('@/hooks/use-generate-commit-msg', () => ({
  useGenerateCommitMsg: () => ({
    generatingMsg: false,
    handleGenerateCommitMsg: vi.fn(),
    abortGenerate: vi.fn(),
  }),
}));

mock.module('@/hooks/use-publish-state', () => ({
  usePublishState: () => ({
    remoteUrl: null,
    publishDialogOpen: false,
    setPublishDialogOpen: vi.fn(),
    handlePublishSuccess: vi.fn(),
  }),
}));

mock.module('@/hooks/use-file-tree-state', () => ({
  useFileTreeState: () => ({
    filteredDiffs: [],
    collapsedFolders: new Set(),
    toggleFolder: vi.fn(),
    handleCollapseAllFolders: vi.fn(),
    handleExpandAllFolders: vi.fn(),
    hasFolders: false,
    allFoldersCollapsed: false,
    expandedSubmodules: new Set(),
    submoduleExpansions: new Map(),
    toggleSubmodule: vi.fn(),
    resolveSubmoduleEntry: vi.fn(),
    treeRows: [],
    visibleFiles: [],
    visiblePaths: new Set(),
  }),
}));

mock.module('@/hooks/use-stash-state', () => ({
  useStashState: () => ({ stashEntries: [], refreshStashList: vi.fn() }),
}));

mock.module('@/hooks/use-commit-workflow', () => ({
  useCommitWorkflow: () => ({
    selectedAction: 'commit',
    setSelectedAction: vi.fn(),
    actionInProgress: false,
    setActionInProgress: vi.fn(),
    pushInProgress: false,
    mergeInProgress: false,
    prInProgress: false,
    prDialog: null,
    setPrDialog: vi.fn(),
    mergeDialog: null,
    setMergeDialog: vi.fn(),
    hasRebaseConflict: false,
    setHasRebaseConflict: vi.fn(),
    justCompletedWorkflowRef: workflow.justCompleted,
    workflowsEnded: workflow.ended,
    commitInProgress: false,
    commitEntry: null,
    commitProgressId: null,
    handleCommitAction: vi.fn(),
    handlePushOnly: vi.fn(),
    openMergeDialog: vi.fn(),
    handleMergeWithTarget: vi.fn(),
    handleCreatePROnly: vi.fn(),
  }),
}));

mock.module('@/hooks/use-review-actions', () => ({
  useReviewActions: () => ({}),
}));

function baseArgs(
  currentBranch: string | undefined,
  reviewSubTab: 'changes' | 'graph' = 'changes',
) {
  return {
    effectiveThreadId: undefined,
    projectModeId: 'p1',
    hasGitContext: true,
    gitContextKey: 'p1',
    threadProjectId: 'p1',
    selectedProjectId: 'p1',
    baseBranch: 'main',
    threadBranch: undefined,
    currentBranch,
    basePath: '/repo',
    isAgentRunning: false,
    gitStatus: undefined,
    unpushedCommitCount: 0,
    remoteCheckProjectId: 'p1',
    reviewPaneOpen: true,
    reviewSubTab,
    closeRightPanel: vi.fn(),
    setConfirmDialog: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('useReviewState reset effect', () => {
  test('does not re-reset/refresh when the branch name merely hydrates after mount', async () => {
    const { rerender } = renderHook(
      (branch: string | undefined) => useReviewState(baseArgs(branch)),
      {
        initialProps: undefined,
      },
    );

    // Mount: one reset → one refresh (context became defined).
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    abortSpy.mockClear();

    // `currentBranch` resolves async from undefined → "main" within the SAME
    // context. This is not a real checkout, so the destructive reset must be
    // skipped — otherwise it clears a freshly-loaded summary and races a second
    // refresh, leaving the Changes tab stuck on "No changes".
    rerender('main');
    await Promise.resolve();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(abortSpy).not.toHaveBeenCalled();

    // A genuine checkout (value → value) still resets + refreshes.
    rerender('feature/x');
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
    expect(abortSpy).toHaveBeenCalled();
  });

  test('refreshes when the already-open review pane switches back to the Changes tab', async () => {
    const { rerender } = renderHook(
      (tab: 'changes' | 'graph') => useReviewState(baseArgs('main', tab)),
      {
        initialProps: 'graph',
      },
    );

    // Mount still performs the normal context refresh.
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));

    rerender('changes');

    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
  });

  test('refreshes in place when a local thread of the shown project takes over', async () => {
    // Regression: sending the first prompt from a project's compose screen moved
    // the pane from the project to the new local-mode thread. Same checkout,
    // same files, but the list was emptied before the refresh: the pane blinked.
    const { rerender } = renderHook(
      (ctx: { key: string; path: string }) =>
        useReviewState({
          ...baseArgs('main'),
          gitContextKey: ctx.key,
          basePath: ctx.path,
        }),
      { initialProps: { key: 'p1::p1', path: '/repo' } },
    );
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    setDiffCacheSpy.mockClear();

    rerender({ key: 't1::p1', path: '/repo' });
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
    expect(setDiffCacheSpy).not.toHaveBeenCalled();

    // Another checkout (a worktree) still starts from an empty list.
    rerender({ key: 't2::p1', path: '/repo-worktrees/t2' });
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(3));
    expect(setDiffCacheSpy).toHaveBeenCalled();
  });
});

// The files are read when the runner says the workflow ended, before its
// progress closes: nothing else changes at that moment.
test('the pane closes when a workflow ends on a checkout that was already read clean', () => {
  const args = baseArgs('main');
  const { rerender } = renderHook(() => useReviewState(args));
  expect(args.closeRightPanel).not.toHaveBeenCalled();
  workflow.ended += 1;
  workflow.justCompleted.current = true;
  rerender();
  expect(args.closeRightPanel).toHaveBeenCalledTimes(1);
  rerender();
  expect(args.closeRightPanel).toHaveBeenCalledTimes(1);
});
