import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync, ResultAsync } from 'neverthrow';

import {
  uncommittedStatsRefreshKey,
  useBranchUncommittedStats,
} from '@/components/commit-graph/use-branch-uncommitted-stats';
import { api } from '@/lib/api';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { notifyUncommittedStatsChanged } from '@/lib/git-history-invalidation';
import type { GraphBranchSummary } from '@/lib/graph-refs';

function summary(
  branch: string,
  state: GraphBranchSummary['state'],
  localHash: string | undefined = 'aaa',
): GraphBranchSummary {
  return {
    branch,
    localRef: localHash ? `refs/heads/${branch}` : undefined,
    localHash,
    isCurrent: false,
    ahead: 0,
    behind: 0,
    state,
    primaryAction: 'none',
  };
}

const onlyFeat = [summary('feat', 'synced')];
const clean = { state: 'clean', dirtyFileCount: 0, linesAdded: 0, linesDeleted: 0 };
const dirty = { state: 'dirty', dirtyFileCount: 1, linesAdded: 4, linesDeleted: 1 };

describe('uncommittedStatsRefreshKey', () => {
  const summaries = [summary('main', 'synced'), summary('feat', 'behind', 'bbb')];

  test('changes when the git status of this checkout refreshes with other numbers', () => {
    expect(uncommittedStatsRefreshKey(clean, summaries)).not.toBe(
      uncommittedStatsRefreshKey(dirty, summaries),
    );
    expect(uncommittedStatsRefreshKey(dirty, summaries)).toBe(
      uncommittedStatsRefreshKey({ ...dirty }, summaries),
    );
  });

  test('changes when a local tip moves, whatever its sync state, and not on order', () => {
    const moved = [summary('main', 'synced'), summary('feat', 'behind', 'ccc')];
    expect(uncommittedStatsRefreshKey(clean, summaries)).not.toBe(
      uncommittedStatsRefreshKey(clean, moved),
    );
    expect(uncommittedStatsRefreshKey(clean, [...summaries].reverse())).toBe(
      uncommittedStatsRefreshKey(clean, summaries),
    );
    // A remote-only branch has no checkout: its tip does not count.
    expect(
      uncommittedStatsRefreshKey(clean, [...summaries, summary('remote', 'remote-only', '')]),
    ).toBe(uncommittedStatsRefreshKey(clean, summaries));
  });
});

describe('useBranchUncommittedStats', () => {
  const restore: Array<() => void> = [];
  afterEach(() => {
    for (const undo of restore.splice(0)) undo();
  });

  const stats: BranchUncommittedStatsDTO[] = [
    {
      branch: 'feat',
      worktreePath: '/wt/feat',
      isCurrent: false,
      filesChanged: 1,
      linesAdded: 2,
      linesDeleted: 0,
    },
  ];

  test('asks for every checked-out branch, synced ones included, and reloads when the status refreshes', async () => {
    const spy = spyOn(api, 'projectBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats }),
    );
    restore.push(() => spy.mockRestore());
    const summaries = [summary('feat', 'synced')];

    const { result, rerender } = renderHook(
      ({ status }) =>
        useBranchUncommittedStats({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: undefined,
          projectModeId: 'p1',
          repositoryKey: 'project:p1',
          status,
          summaries,
        }),
      { initialProps: { status: clean } },
    );

    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('p1');

    rerender({ status: dirty });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    // The stats stay shown while they reload.
    expect(result.current.get('feat')?.linesAdded).toBe(2);
  });

  test('asks again when the runtime says the stats of this view changed', async () => {
    let linesAdded = 2;
    const spy = spyOn(api, 'projectBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats: [{ ...stats[0], linesAdded }] }),
    );
    restore.push(() => spy.mockRestore());
    const { result } = renderHook(() =>
      useBranchUncommittedStats({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: undefined,
        projectModeId: 'p1',
        repositoryKey: 'project:p1',
        status: clean,
        summaries: onlyFeat,
      }),
    );
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));

    linesAdded = 9;
    act(() => notifyUncommittedStatsChanged('p2'));
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => notifyUncommittedStatsChanged('p1'));
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(9));
  });

  test('asks nothing while hidden', () => {
    const spy = spyOn(api, 'getBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats }),
    );
    restore.push(() => spy.mockRestore());
    const { result } = renderHook(() =>
      useBranchUncommittedStats({
        visible: false,
        hasGitContext: true,
        effectiveThreadId: 't1',
        projectModeId: null,
        repositoryKey: 'project:p1',
        status: dirty,
        summaries: [],
      }),
    );
    expect(spy).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  test('waits until branch summaries exist before fetching', async () => {
    const spy = spyOn(api, 'getBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats }),
    );
    restore.push(() => spy.mockRestore());

    const { result, rerender } = renderHook(
      ({ summaries }) =>
        useBranchUncommittedStats({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: 't1',
          projectModeId: null,
          repositoryKey: 'project:p1',
          status: clean,
          summaries,
        }),
      { initialProps: { summaries: [] as GraphBranchSummary[] } },
    );

    await Promise.resolve();
    expect(spy).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);

    rerender({ summaries: [summary('feat', 'synced')] });
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("another thread of the repository keeps the last stats, another repository's never show", async () => {
    const spy = spyOn(api, 'getBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats }),
    );
    restore.push(() => spy.mockRestore());
    const { result, rerender } = renderHook(
      ({ threadId, repositoryKey }) =>
        useBranchUncommittedStats({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: threadId,
          projectModeId: null,
          repositoryKey,
          status: clean,
          summaries: onlyFeat,
        }),
      { initialProps: { threadId: 't1', repositoryKey: 'project:p1' } },
    );
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));
    const shown = result.current;

    spy.mockImplementation(() => ResultAsync.fromSafePromise(new Promise(() => {})));
    rerender({ threadId: 't2', repositoryKey: 'project:p1' });
    expect(spy.mock.calls.at(-1)?.[0]).toBe('t2');
    expect(result.current).toBe(shown);

    rerender({ threadId: 't3', repositoryKey: 'thread:t3' });
    expect(result.current.size).toBe(0);
  });
});
