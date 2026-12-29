import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import type { GitStatusInfo } from '@funny/shared';
import { advanceTimersByTimeAsync } from '@funny/test-kit';
import { act, renderHook } from '@testing-library/react';

import { seedGitStatus } from '@/data/git/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { useGitHistoryAutoRefresh } from '@/hooks/use-git-history-auto-refresh';
import { EVERY_GIT_HISTORY, notifyGitHistoryChanged } from '@/lib/git-history-invalidation';
import { HISTORY_REFRESH_DEBOUNCE_MS } from '@/machines/history-refresh-machine';

const thread = buildThread({ id: 't1', projectId: 'p1', branch: 'main' });
const clean: GitStatusInfo = {
  threadId: 't1',
  branchKey: '',
  state: 'clean',
  dirtyFileCount: 0,
  unpushedCommitCount: 0,
  unpulledCommitCount: 0,
  hasRemoteBranch: true,
  isMergedIntoBase: false,
  linesAdded: 0,
  linesDeleted: 0,
};

function setStatus(status: GitStatusInfo) {
  act(() => {
    seedGitStatus([[thread, status]]);
  });
}

function renderAutoRefresh(visible = true) {
  const refresh = vi.fn(async () => {});
  const view = renderHook(
    ({ visible: v }: { visible: boolean }) =>
      useGitHistoryAutoRefresh({
        effectiveThreadId: 't1',
        projectModeId: null,
        contextKey: 't1::p1::true',
        visible: v,
        enabled: true,
        busy: false,
        refresh,
      }),
    { initialProps: { visible } },
  );
  return { ...view, refresh };
}

async function flushDebounce() {
  await act(async () => {
    await advanceTimersByTimeAsync(HISTORY_REFRESH_DEBOUNCE_MS);
  });
}

describe('useGitHistoryAutoRefresh', () => {
  beforeEach(() => {
    // bun fakes timers and Date together; it takes no `toFake` list.
    vi.useFakeTimers();
    seedProjectThreads({ p1: [thread] });
    seedGitStatus([]);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('the first status for a context is a baseline, not a change', async () => {
    const { refresh } = renderAutoRefresh();
    setStatus(clean);
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();
  });

  test('reloads after a commit lands in the git-status store', async () => {
    setStatus({ ...clean, state: 'dirty', dirtyFileCount: 2, linesAdded: 5 });
    const { refresh } = renderAutoRefresh();
    setStatus({ ...clean, state: 'unpushed', unpushedCommitCount: 1 });
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('ignores file edits that do not touch history', async () => {
    setStatus({ ...clean, state: 'dirty', dirtyFileCount: 1, linesAdded: 1 });
    const { refresh } = renderAutoRefresh();
    setStatus({ ...clean, state: 'dirty', dirtyFileCount: 4, linesAdded: 30 });
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();
  });

  // Regression: an agent's first edit reloaded the whole graph.
  test('ignores the first edit of a clean tree, and still sees the commit after it', async () => {
    setStatus(clean);
    const { refresh } = renderAutoRefresh();
    setStatus({ ...clean, state: 'dirty', dirtyFileCount: 1, linesAdded: 1 });
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();

    // An amend: the counts stay, the tree is clean again.
    setStatus(clean);
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('defers the reload of a hidden tab until it is revealed', async () => {
    setStatus(clean);
    const { refresh, rerender } = renderAutoRefresh(false);
    setStatus({ ...clean, unpulledCommitCount: 2 });
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();

    // The reload's follow-up state lands once refresh() resolves.
    await act(async () => rerender({ visible: true }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('an explicit invalidate merges with the status change into one reload', async () => {
    setStatus({ ...clean, unpushedCommitCount: 1, state: 'unpushed' });
    const { result, refresh } = renderAutoRefresh();
    // After a push: the forced status refetch lands, then the caller invalidates.
    setStatus(clean);
    act(() => result.current());
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('invalidate alone reloads when the status does not move (non-current branch push)', async () => {
    setStatus(clean);
    const { result, refresh } = renderAutoRefresh();
    act(() => result.current());
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("reloads when a ref of the thread's project moves, not of another project", async () => {
    const { refresh } = renderAutoRefresh();
    act(() => notifyGitHistoryChanged('p2'));
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();

    act(() => notifyGitHistoryChanged('p1'));
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('reloads after a reconnection, which may have missed a change', async () => {
    const { refresh } = renderAutoRefresh();
    act(() => notifyGitHistoryChanged(EVERY_GIT_HISTORY));
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('reloads when the runtime reports a late PR for this history, not for another', async () => {
    setStatus(clean);
    const { refresh } = renderAutoRefresh();
    act(() => notifyGitHistoryChanged('t2'));
    await flushDebounce();
    expect(refresh).not.toHaveBeenCalled();

    act(() => notifyGitHistoryChanged('t1'));
    await flushDebounce();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
