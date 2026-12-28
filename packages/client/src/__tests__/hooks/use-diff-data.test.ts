import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { badRequest, conflict, internal, notFound } from '@funny/shared/errors';
import { act, renderHook, waitFor } from '@testing-library/react';
import { errAsync, ok, okAsync } from 'neverthrow';
import { useState } from 'react';

import { checkoutMayHaveChanged } from '@/data/git/ask';
import { useDiffData } from '@/hooks/use-diff-data';
import * as telemetry from '@/lib/telemetry';
import { useReviewPaneStore } from '@/stores/review-pane-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const { gitApiMock, fetchForThread } = (() => ({
  gitApiMock: {
    getDiffSummary: vi.fn(),
    getFileDiff: vi.fn(),
    projectDiffSummary: vi.fn(),
    projectFileDiff: vi.fn(),
  },
  fetchForThread: vi.fn(),
}))();

mock.module('@/lib/api/git', () => ({
  gitApi: gitApiMock,
}));

mock.module('@/data/git/actions', () => ({ fetchForThread, fetchProjectStatus: vi.fn() }));

mock.module('@/hooks/use-auto-refresh-diff', () => ({
  useAutoRefreshDiff: vi.fn(),
}));

function useDiffHarness({
  initialSummaries = [{ path: 'Dockerfile.dev', status: 'modified', staged: false }],
  initialSelectedFile = 'Dockerfile.dev',
  dirtyFileCount,
  linesAdded,
  linesDeleted,
  currentBranch,
  threadId = 't1',
  managedContextReset,
  worktreeMissing,
}: {
  threadId?: string;
  worktreeMissing?: boolean;
  initialSummaries?: FileDiffSummary[];
  initialSelectedFile?: string | null;
  dirtyFileCount?: number;
  linesAdded?: number;
  linesDeleted?: number;
  currentBranch?: string;
  managedContextReset?: boolean;
} = {}) {
  const [summaries, setSummaries] = useState<FileDiffSummary[]>(initialSummaries);
  const [selectedFile, setSelectedFile] = useState<string | null>(initialSelectedFile);
  const [checkedFiles, setCheckedFiles] = useState<Set<string>>(new Set());

  const diffData = useDiffData({
    hasGitContext: true,
    effectiveThreadId: threadId,
    projectModeId: null,
    selectedFile,
    expandedFile: null,
    reviewPaneOpen: true,
    currentBranch,
    summaries,
    setSummaries,
    submoduleExpansions: new Map(),
    setSelectedFile,
    setCheckedFiles,
    dirtyFileCount,
    linesAdded,
    linesDeleted,
    managedContextReset,
    worktreeMissing,
  });

  return { ...diffData, selectedFile, summaries, checkedFiles, setCheckedFiles };
}

afterEach(() => resetTestDataLayer());

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
  gitApiMock.getDiffSummary.mockReturnValue(
    okAsync({
      files: [{ path: 'Dockerfile.dev', status: 'modified', staged: false }],
      total: 1,
      truncated: false,
    }),
  );
  gitApiMock.getFileDiff.mockReturnValue(okAsync({ diff: 'fresh diff' }));
});

/** Props of the harness when a test changes the status counts. */
interface DirtyCountProps {
  threadId: string;
  dirtyFileCount?: number;
  linesAdded?: number;
}

/** Props of the harness when a test changes the checked-out branch. */
interface BranchProps {
  currentBranch?: string;
}

/** A pane whose first list is `paths`, with a way to read another list and see what is checked. */
async function paneWith(...paths: string[]) {
  const { result } = renderHook(() =>
    useDiffHarness({ initialSummaries: [], initialSelectedFile: null }),
  );
  const refreshTo = async (...next: string[]) => {
    const files = next.map((path) => ({ path, status: 'modified', staged: false }));
    gitApiMock.getDiffSummary.mockReturnValue(
      okAsync({ files, total: files.length, truncated: false }),
    );
    await act(() => result.current.refresh());
    return [...result.current.checkedFiles];
  };
  const check = (...checked: string[]) =>
    act(() => result.current.setCheckedFiles(new Set(checked)));
  expect(await refreshTo(...paths)).toEqual(paths);
  return { refreshTo, check };
}

describe('the checked files after a refresh', () => {
  // Regression: any refresh with a file unchecked checked every file again, so
  // a discard or a commit took the one the user had just left out.
  test('an unchecked file stays unchecked, and a new one is checked', async () => {
    const { refreshTo, check } = await paneWith('a.ts', 'b.ts');
    check('a.ts');
    expect(await refreshTo('a.ts', 'b.ts')).toEqual(['a.ts']);
    expect(await refreshTo('a.ts', 'b.ts', 'new.ts')).toEqual(['a.ts', 'new.ts']);
  });

  test('none stays none until a new file shows', async () => {
    const { refreshTo, check } = await paneWith('a.ts', 'b.ts');
    check();
    expect(await refreshTo('a.ts', 'b.ts')).toEqual([]);
    expect(await refreshTo('a.ts', 'b.ts', 'new.ts')).toEqual(['new.ts']);
  });

  test('the rest is checked once every checked file left the list', async () => {
    const { refreshTo, check } = await paneWith('a.ts', 'b.ts');
    check('a.ts');
    expect(await refreshTo('b.ts')).toEqual(['b.ts']);
  });
});

describe('useDiffData', () => {
  test('reloads the selected file diff on refresh even when the path is already cached', async () => {
    const { result } = renderHook(() => useDiffHarness());

    act(() => {
      result.current.setDiffCache(new Map([['Dockerfile.dev', 'stale diff']]));
    });

    await act(async () => {
      await result.current.refresh();
    });

    expect(gitApiMock.getFileDiff).toHaveBeenCalledWith(
      't1',
      'Dockerfile.dev',
      false,
      expect.any(AbortSignal),
      undefined,
    );
    await waitFor(() => {
      expect(result.current.diffCache.get('Dockerfile.dev')).toBe('fresh diff');
    });
  });

  test('publishes refreshed file summaries while the visible file diff is still loading', async () => {
    let resolveDiff!: () => void;
    gitApiMock.getFileDiff.mockReturnValue(
      new Promise((resolve) => {
        resolveDiff = () => resolve(ok({ diff: 'fresh diff' }));
      }),
    );

    const { result } = renderHook(() =>
      useDiffHarness({ initialSummaries: [], initialSelectedFile: null }),
    );

    act(() => {
      void result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.summaries).toEqual([
        { path: 'Dockerfile.dev', status: 'modified', staged: false },
      ]);
    });
    expect(result.current.selectedFile).toBe('Dockerfile.dev');

    await act(async () => {
      resolveDiff();
    });

    await waitFor(() => {
      expect(result.current.diffCache.get('Dockerfile.dev')).toBe('fresh diff');
    });
  });

  test('recovers when git status is dirty but the diff summary state is empty', async () => {
    const { result } = renderHook(() =>
      useDiffHarness({
        initialSummaries: [],
        initialSelectedFile: null,
        dirtyFileCount: 41,
        linesAdded: 1551,
        linesDeleted: 158,
      }),
    );

    await waitFor(() => {
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledWith(
        't1',
        undefined,
        undefined,
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(result.current.summaries).toEqual([
        { path: 'Dockerfile.dev', status: 'modified', staged: false },
      ]);
    });
  });

  test('retries recovery after a failed initial refresh once fresh git status arrives', async () => {
    // The first refresh fails — e.g. the runner was still reconnecting on app
    // entry — so the panel lands in loadError with an empty summary.
    gitApiMock.getDiffSummary.mockReturnValueOnce(errAsync(badRequest('runner offline')));

    const { result, rerender } = renderHook(
      (props: { dirtyFileCount: number }) =>
        useDiffHarness({
          initialSummaries: [],
          initialSelectedFile: null,
          dirtyFileCount: props.dirtyFileCount,
        }),
      { initialProps: { dirtyFileCount: 0 } },
    );

    await waitFor(() => {
      expect(result.current.loadError).toBe(true);
    });
    expect(result.current.loadErrorMessage).toBe('runner offline');
    expect(result.current.summaries).toEqual([]);

    // Fresh git status reports a dirty worktree. Recovery must retry even though
    // the previous attempt errored (regression: loadError used to bail forever).
    rerender({ dirtyFileCount: 5 });

    await waitFor(() => {
      expect(result.current.summaries).toEqual([
        { path: 'Dockerfile.dev', status: 'modified', staged: false },
      ]);
    });
    expect(result.current.loadError).toBe(false);
    expect(result.current.loadErrorMessage).toBeNull();
  });

  test('loads the initial summary when the review pane mounts open with empty state', async () => {
    const { result } = renderHook(() =>
      useDiffHarness({
        initialSummaries: [],
        initialSelectedFile: null,
      }),
    );

    await waitFor(() => {
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledWith(
        't1',
        undefined,
        undefined,
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(result.current.summaries).toEqual([
        { path: 'Dockerfile.dev', status: 'modified', staged: false },
      ]);
    });
  });

  test('recovers an empty early summary when the branch hydrates after a thread switch', async () => {
    gitApiMock.getDiffSummary
      .mockReturnValueOnce(
        okAsync({
          files: [],
          total: 0,
          truncated: false,
        }),
      )
      .mockReturnValue(
        okAsync({
          files: [{ path: 'Dockerfile.dev', status: 'modified', staged: false }],
          total: 1,
          truncated: false,
        }),
      );

    const noBranch: BranchProps = { currentBranch: undefined };
    const { result, rerender } = renderHook(
      (props: BranchProps) =>
        useDiffHarness({
          initialSummaries: [],
          initialSelectedFile: null,
          currentBranch: props.currentBranch,
        }),
      { initialProps: noBranch },
    );

    await waitFor(() => {
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(1);
    });
    expect(result.current.summaries).toEqual([]);

    rerender({ currentBranch: 'main' });

    await waitFor(() => {
      expect(result.current.summaries).toEqual([
        { path: 'Dockerfile.dev', status: 'modified', staged: false },
      ]);
    });
  });

  test('a refresh that finds a clean tree is not repeated by the ensure-loaded effect', async () => {
    gitApiMock.getDiffSummary.mockReturnValue(okAsync({ files: [], total: 0, truncated: false }));
    const { result } = renderHook(() => useDiffHarness({ dirtyFileCount: 0 }));

    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.summaries).toEqual([]);
    expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(1);
  });

  describe('a thread whose worktree is gone', () => {
    const empty = { initialSummaries: [], initialSelectedFile: null, dirtyFileCount: 0 };

    test('does not ask for a summary the runner can only refuse', async () => {
      const { result } = renderHook(() => useDiffHarness({ ...empty, worktreeMissing: true }));

      await act(async () => {
        await result.current.refresh();
        await result.current.refreshForContextChange();
      });

      expect(gitApiMock.getDiffSummary).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);
      expect(result.current.loadError).toBe(false);
      // The status request still runs: it notices a thread that got another checkout.
      expect(fetchForThread).toHaveBeenCalledWith('t1');
    });

    test('stops loading when the worktree is found missing during a request', async () => {
      gitApiMock.getDiffSummary.mockReturnValue(new Promise(() => {}));
      const { result, rerender } = renderHook(
        (props: { worktreeMissing: boolean }) => useDiffHarness({ ...empty, ...props }),
        { initialProps: { worktreeMissing: false } },
      );
      await waitFor(() => expect(result.current.loading).toBe(true));

      rerender({ worktreeMissing: true });
      await act(async () => {
        await result.current.refresh();
      });

      expect(result.current.loading).toBe(false);
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(1);
    });

    test('loads the summary once the worktree is restored', async () => {
      const { result, rerender } = renderHook(
        (props: { worktreeMissing: boolean }) =>
          useDiffHarness({ ...empty, managedContextReset: true, ...props }),
        { initialProps: { worktreeMissing: true } },
      );
      expect(gitApiMock.getDiffSummary).not.toHaveBeenCalled();

      rerender({ worktreeMissing: false });

      await waitFor(() => expect(result.current.summaries).toHaveLength(1));
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(1);
    });
  });

  describe('a summary load that fails', () => {
    const spyOnConsoleError = () => vi.spyOn(console, 'error').mockImplementation(() => {});
    const spyOnMetric = () => vi.spyOn(telemetry, 'metric').mockImplementation(() => {});
    let consoleError: ReturnType<typeof spyOnConsoleError>;
    let metric: ReturnType<typeof spyOnMetric>;

    beforeEach(() => {
      consoleError = spyOnConsoleError();
      metric = spyOnMetric();
    });

    afterEach(() => {
      consoleError.mockRestore();
      metric.mockRestore();
    });

    async function failWith(error: ReturnType<typeof badRequest>) {
      gitApiMock.getDiffSummary.mockReturnValue(errAsync(error));
      const { result } = renderHook(() =>
        useDiffHarness({ initialSummaries: [], initialSelectedFile: null }),
      );
      // Settle inside act: React reports an update outside it through console.error.
      await act(async () => {});
      expect(result.current.loadError).toBe(true);
      expect(result.current.loadErrorMessage).toBe(error.message);
      expect(metric).toHaveBeenCalledWith(
        'review.refresh_outcome',
        1,
        expect.objectContaining({
          attributes: { outcome: 'error', threadId: 't1', error: error.message },
        }),
      );
    }

    const worktreeMissing = {
      ...conflict("This thread's worktree no longer exists at /work/gone."),
      code: 'worktree-missing',
    };
    const folderMissing = badRequest(
      'The project folder "/work/app" could not be found. It may have been moved or deleted. Restore it at this location and retry, or remove this project and add it again from its new location.',
    );

    test.each([
      ['a missing worktree', worktreeMissing],
      ['a missing thread', notFound('Thread not found')],
      ['a missing project folder', folderMissing],
    ])('does not log %s as an error', async (_name, error) => {
      await failWith(error);

      expect(consoleError).not.toHaveBeenCalled();
    });

    test.each([
      ['another bad request', badRequest('runner offline')],
      [
        'a project folder that cannot be read',
        badRequest('The project folder "/work/app" cannot be accessed. Check its permissions.'),
      ],
      ['something else not found', notFound('Project not found')],
      ['another conflict', conflict('A merge is in progress')],
      ['an internal error', internal('boom')],
    ])('still logs %s as an error', async (_name, error) => {
      await failWith(error);

      expect(consoleError).toHaveBeenCalledWith('Failed to load diff summary:', error);
    });
  });

  describe('switching back to a context seen moments ago', () => {
    const t1Files = [{ path: 'a.ts', status: 'modified' as const, staged: false }];
    const t2Files = [{ path: 'b.ts', status: 'modified' as const, staged: false }];

    function summaryFor(threadId: string) {
      const files = threadId === 't1' ? t1Files : t2Files;
      return okAsync({ files, total: files.length, truncated: false });
    }

    interface SwitchProps {
      threadId: string;
      dirtyFileCount: number;
    }

    async function switchTo(
      hook: {
        result: { current: ReturnType<typeof useDiffHarness> };
        rerender: (p: SwitchProps) => void;
      },
      props: SwitchProps,
    ) {
      hook.rerender(props);
      await act(async () => {
        await hook.result.current.refreshForContextChange();
      });
    }

    function renderSwitching() {
      gitApiMock.getDiffSummary.mockImplementation((threadId: string) => summaryFor(threadId));
      return renderHook(
        (props: SwitchProps) =>
          useDiffHarness({ threadId: props.threadId, dirtyFileCount: props.dirtyFileCount }),
        { initialProps: { threadId: 't1', dirtyFileCount: 1 } },
      );
    }

    test('reuses its summary while its git status is unchanged', async () => {
      const hook = renderSwitching();
      await act(async () => {
        await hook.result.current.refreshForContextChange();
      });
      await switchTo(hook, { threadId: 't2', dirtyFileCount: 1 });
      expect(hook.result.current.summaries).toEqual(t2Files);
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(2);

      await switchTo(hook, { threadId: 't1', dirtyFileCount: 1 });

      expect(hook.result.current.summaries).toEqual(t1Files);
      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(2);
    });

    test('asks again when its files changed meanwhile', async () => {
      const hook = renderSwitching();
      await act(async () => {
        await hook.result.current.refreshForContextChange();
      });
      await switchTo(hook, { threadId: 't2', dirtyFileCount: 1 });

      checkoutMayHaveChanged({ threadId: 't1', projectModeId: null });
      await switchTo(hook, { threadId: 't1', dirtyFileCount: 2 });

      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(3);
    });

    test('an explicit refresh always asks', async () => {
      const hook = renderSwitching();
      await act(async () => {
        await hook.result.current.refreshForContextChange();
      });

      await act(async () => {
        await hook.result.current.refresh();
      });

      expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(2);
    });
  });

  test('with managedContextReset, defers mount and context switches to parent but still recovers on status change', async () => {
    const { rerender } = renderHook(
      (props: { threadId: string; dirtyFileCount: number }) =>
        useDiffHarness({
          threadId: props.threadId,
          initialSummaries: [],
          initialSelectedFile: null,
          dirtyFileCount: props.dirtyFileCount,
          managedContextReset: true,
        }),
      { initialProps: { threadId: 't1', dirtyFileCount: 0 } },
    );

    // Mount: parent's reset effect owns the initial fetch, so ensure-loaded stays quiet.
    await Promise.resolve();
    expect(gitApiMock.getDiffSummary).not.toHaveBeenCalled();

    // Context switch: parent's reset effect owns the switch fetch too.
    rerender({ threadId: 't2', dirtyFileCount: 0 });
    await Promise.resolve();
    expect(gitApiMock.getDiffSummary).not.toHaveBeenCalled();

    // Same context, later git status reports dirty files while summaries is still empty:
    // ensure-loaded recovers with one fetch.
    rerender({ threadId: 't2', dirtyFileCount: 3 });
    await waitFor(() => expect(gitApiMock.getDiffSummary).toHaveBeenCalledTimes(1));
  });

  test('moved status counts signal the files changed, in one context only', () => {
    const signal = () => useReviewPaneStore.getState().dirtySignal;
    const initialProps: DirtyCountProps = { threadId: 't1' };
    const { rerender } = renderHook(
      (props: DirtyCountProps) => useDiffHarness({ linesDeleted: 0, ...props }),
      { initialProps },
    );
    const start = signal();

    // The first counts are what is on screen, and the same counts say nothing.
    rerender({ threadId: 't1', dirtyFileCount: 1, linesAdded: 1 });
    rerender({ threadId: 't1', dirtyFileCount: 1, linesAdded: 1 });
    expect(signal()).toBe(start);

    rerender({ threadId: 't1', dirtyFileCount: 1, linesAdded: 2 });
    expect(signal()).toBe(start + 1);
    expect(useReviewPaneStore.getState().dirtyThreadId).toBe('t1');

    // Another thread's counts differ without anything having changed.
    rerender({ threadId: 't2', dirtyFileCount: 7, linesAdded: 9 });
    expect(signal()).toBe(start + 1);
  });
});
