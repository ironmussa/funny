import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { internal } from '@funny/shared/errors';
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

  describe('a notice that names branches', () => {
    type Answer = { stats: BranchUncommittedStatsDTO[] };
    const of = (branch: string, linesAdded: number): BranchUncommittedStatsDTO => ({
      ...stats[0],
      branch,
      worktreePath: `/wt/${branch}`,
      linesAdded,
    });

    /** The hook over requests that answer when told to, in any order. */
    function open(mode: 'thread' | 'project' = 'project') {
      const requests: {
        id: string;
        branches: readonly string[] | undefined;
        answer: (...stats: BranchUncommittedStatsDTO[]) => Promise<void>;
        fail: () => Promise<void>;
      }[] = [];
      const ask = (id: string, _signal?: AbortSignal, branches?: readonly string[]) => {
        let resolve: (answer: Answer) => void = () => {};
        let reject: (error: Error) => void = () => {};
        const promise = new Promise<Answer>((onAnswer, onFail) => {
          resolve = onAnswer;
          reject = onFail;
        });
        requests.push({
          id,
          branches,
          answer: (...answered) => act(async () => resolve({ stats: answered })),
          fail: () => act(async () => reject(new Error('offline'))),
        });
        return ResultAsync.fromPromise(promise, (error) => internal(String(error)));
      };
      const byThread = spyOn(api, 'getBranchUncommittedStats').mockImplementation(ask);
      const byProject = spyOn(api, 'projectBranchUncommittedStats').mockImplementation(ask);
      restore.push(
        () => byThread.mockRestore(),
        () => byProject.mockRestore(),
      );
      const { result, rerender } = renderHook(
        (props) =>
          useBranchUncommittedStats({
            visible: true,
            hasGitContext: true,
            effectiveThreadId: mode === 'thread' ? props.id : undefined,
            projectModeId: mode === 'thread' ? null : props.id,
            repositoryKey: props.repositoryKey,
            status: props.status,
            summaries: onlyFeat,
          }),
        { initialProps: { id: 'v1', repositoryKey: 'r1', status: clean } },
      );
      return {
        requests,
        result,
        rerender,
        shown: () =>
          Object.fromEntries(
            [...result.current].map(([branch, { linesAdded }]) => [branch, linesAdded]),
          ),
        notice: (branches?: string[]) => act(() => notifyUncommittedStatsChanged('v1', branches)),
      };
    }

    for (const mode of ['thread', 'project'] as const) {
      test(`asks only for those and merges the answer (${mode})`, async () => {
        const graph = open(mode);
        await graph.requests[0].answer(of('feat', 2), of('done', 3), of('other', 4));
        const other = graph.result.current.get('other');

        graph.notice(['feat', 'done']);
        expect(graph.requests.map(({ id, branches }) => [id, branches])).toEqual([
          ['v1', undefined],
          ['v1', ['feat', 'done']],
        ]);
        expect(graph.shown()).toEqual({ feat: 2, done: 3, other: 4 });
        // `done` is not in the answer: its checkout is clean now.
        await graph.requests[1].answer(of('feat', 9));
        expect(graph.shown()).toEqual({ feat: 9, other: 4 });
        expect(graph.result.current.get('other')).toBe(other);
      });
    }

    test('keeps the same map when the numbers are the same', async () => {
      const graph = open();
      await graph.requests[0].answer(of('feat', 2), of('other', 4));
      const before = graph.result.current;
      graph.notice(['feat']);
      await graph.requests[1].answer(of('feat', 2));
      expect(graph.result.current).toBe(before);
    });

    test('asks for every checkout when it names none', async () => {
      const graph = open();
      await graph.requests[0].answer(of('feat', 2), of('other', 4));
      graph.notice();
      graph.notice([]);
      expect(graph.requests.map((request) => request.branches)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      await graph.requests[2].answer(of('feat', 3));
      expect(graph.shown()).toEqual({ feat: 3 });
    });

    test('a full answer asked for before it keeps the newer numbers', async () => {
      const graph = open();
      graph.notice(['feat', 'done']);
      await graph.requests[1].answer(of('feat', 9));
      expect(graph.shown()).toEqual({ feat: 9 });
      await graph.requests[0].answer(of('feat', 2), of('done', 3), of('other', 4));
      expect(graph.shown()).toEqual({ feat: 9, other: 4 });
    });

    test('a full answer asked for after it wins', async () => {
      const graph = open();
      await graph.requests[0].answer(of('feat', 2));
      graph.notice(['feat']);
      graph.rerender({ id: 'v1', repositoryKey: 'r1', status: dirty });
      expect(graph.requests[2].branches).toBeUndefined();
      await graph.requests[2].answer(of('feat', 5), of('other', 4));
      await graph.requests[1].answer(of('feat', 3));
      expect(graph.shown()).toEqual({ feat: 5, other: 4 });
    });

    test('partial requests in flight together each keep their branches', async () => {
      const graph = open();
      await graph.requests[0].answer(of('a', 1), of('b', 1), of('c', 1));
      graph.notice(['a', 'b']);
      graph.notice(['b', 'c']);
      await graph.requests[2].answer(of('b', 3), of('c', 3));
      await graph.requests[1].answer(of('a', 2), of('b', 2));
      expect(graph.shown()).toEqual({ a: 2, b: 3, c: 3 });
    });

    test('a failed request drops only the numbers it asked for', async () => {
      const graph = open();
      await graph.requests[0].answer(of('feat', 2), of('other', 4));
      graph.notice(['feat']);
      await graph.requests[1].fail();
      expect(graph.shown()).toEqual({ other: 4 });
    });

    test("another repository's answer is never merged", async () => {
      const graph = open();
      await graph.requests[0].answer(of('feat', 2), of('other', 4));
      graph.notice(['feat']);
      graph.rerender({ id: 'v2', repositoryKey: 'r2', status: clean });
      await graph.requests[1].answer(of('feat', 9));
      expect(graph.shown()).toEqual({});
      act(() => notifyUncommittedStatsChanged('v2', ['main']));
      await graph.requests[3].answer(of('main', 1));
      expect(graph.shown()).toEqual({ main: 1 });
    });
  });
});
