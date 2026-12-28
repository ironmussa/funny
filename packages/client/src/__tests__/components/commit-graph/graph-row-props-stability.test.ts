import { afterEach, beforeEach, describe, expect, spyOn, test, vi } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync, ResultAsync } from 'neverthrow';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { sameCommitListRowProps } from '@/components/commit-graph/GraphCommitList';
import { useBranchCleanupContext } from '@/components/commit-graph/use-branch-cleanup-context';
import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import { useCommitGraphLog } from '@/components/commit-graph/use-commit-graph-log';
import { useGraphFilters } from '@/components/commit-graph/use-graph-filters';
import { useBranchCheckouts } from '@/components/commit-graph/use-worktree-branches';
import { createDataLayer } from '@/data/data-layer';
import { useProjectWorktreeBranches, useProjectWorktrees } from '@/data/projects/hooks';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { gitApi, type BranchUncommittedStatsDTO } from '@/lib/api/git';
import { worktreesApi } from '@/lib/api/worktrees';
import {
  notifyGitHistoryChanged,
  notifyUncommittedStatsChanged,
} from '@/lib/git-history-invalidation';
import { patchThreadRow } from '@/stores/thread-row-writes';

/**
 * Every commit row of the History tool is memoized on the props the graph
 * shares with all rows and on its own entry. An update that changes nothing the
 * graph shows (a thread row patched while its agent runs, a status refresh, a
 * reload of the log that finds no new commit) must keep these references, or
 * every visible row renders again and the layout is recomputed.
 */

const restore: Array<() => void> = [];
beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: null }));
});
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

describe('useBranchCleanupContext', () => {
  const checkouts = { branches: new Set<string>(), pathByBranch: new Map(), mainBranch: 'main' };

  test('keeps the same context when a thread row changes a field it does not read', () => {
    seedProjectThreads({
      p1: [
        buildThread({ id: 't1', projectId: 'p1', worktreePath: '/wt/a', status: 'running' }),
        buildThread({ id: 't2', projectId: 'p1' }),
      ],
    });
    const { result } = renderHook(() => useBranchCleanupContext('p1', checkouts, false));
    const first = result.current;
    expect(first?.threadByWorktreePath.get('/wt/a')).toEqual({
      id: 't1',
      title: 'Thread',
      active: true,
    });

    act(() => {
      patchThreadRow('t1', (thread) => ({ ...thread, cost: 2, lastAssistantMessage: 'working' }));
      patchThreadRow('t2', (thread) => ({ ...thread, status: 'running' }));
    });
    expect(result.current).toBe(first);

    act(() => {
      patchThreadRow('t1', (thread) => ({ ...thread, status: 'completed' }));
    });
    expect(result.current).not.toBe(first);
    expect(result.current?.threadByWorktreePath.get('/wt/a')?.active).toBe(false);
  });
});

describe('useBranchUncommittedStats', () => {
  test('keeps the same map when a reload finds the same numbers', async () => {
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
    const spy = spyOn(gitApi, 'projectBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats: stats.map((entry) => ({ ...entry })) }),
    );
    restore.push(() => spy.mockRestore());
    const summaries = [
      {
        branch: 'feat',
        localRef: 'refs/heads/feat',
        localHash: 'aaa',
        isCurrent: false,
        ahead: 0,
        behind: 0,
        state: 'synced' as const,
        primaryAction: 'none' as const,
      },
    ];
    const checkouts = [{ branch: 'feat', path: '/wt/feat', isMain: false }];
    const { result } = renderHook(() =>
      useBranchUncommittedStats({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: undefined,
        projectModeId: 'p1',
        checkouts,
        summaries,
      }),
    );
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));
    const first = result.current;

    act(() => notifyUncommittedStatsChanged('p1'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(result.current).toBe(first);
  });
});

describe('useCommitGraphLog', () => {
  function entry(hash: string, parent?: string): GraphEntry {
    return {
      hash,
      shortHash: hash.slice(0, 7),
      author: 'Ada',
      authorEmail: 'ada@example.com',
      authoredAt: 1,
      committer: 'Ada',
      committerEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      message: `commit ${hash}`,
      body: '',
      parentHashes: parent ? [parent] : [],
      refs: [],
      headBranch: null,
    };
  }

  test('a reload that finds the same commits keeps the same entries and sets', async () => {
    let head = 'c3';
    const spy = spyOn(gitApi, 'projectGitGraphLog').mockImplementation(() =>
      okAsync({
        entries: [entry(head, 'c2'), entry('c2', 'c1'), entry('c1')],
        hasMore: false,
        unpushedHashes: [head],
        unpulledHashes: [],
        focus: null,
        remotes: ['origin'],
      }),
    );
    restore.push(() => spy.mockRestore());

    const { result } = renderHook(() => {
      const filters = useGraphFilters();
      return useCommitGraphLog({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: undefined,
        projectModeId: 'p1',
        repositoryKey: 'project:p1',
        contextProjectId: 'p1',
        filters,
        onContextReset: () => {},
      });
    });
    await waitFor(() => expect(result.current.entries).toHaveLength(3));
    const { entries, unpushed, unpulled } = result.current;

    await act(async () => {
      result.current.refreshLog();
    });
    await waitFor(() => expect(result.current.logLoading).toBe(false));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.entries).toBe(entries);
    expect(result.current.unpushed).toBe(unpushed);
    expect(result.current.unpulled).toBe(unpulled);

    // A new commit replaces the list, and the unchanged commits keep their objects.
    head = 'c4';
    await act(async () => {
      result.current.refreshLog();
    });
    await waitFor(() => expect(result.current.entries[0].hash).toBe('c4'));
    expect(result.current.entries).not.toBe(entries);
    expect(result.current.entries[1]).toBe(entries[1]);
    expect(result.current.unpushed).not.toBe(unpushed);
  });

  describe('moving to another thread', () => {
    /** The log of `t1`, then of another thread whose page answers when told to. */
    async function openThenMove(repositoryOfNext: string) {
      const page = (headBranch: string) => ({
        entries: [{ ...entry('c2', 'c1'), headBranch }, entry('c1')],
        hasMore: false,
        unpushedHashes: [],
        unpulledHashes: [],
        focus: null,
        remotes: ['origin'],
      });
      const answers: (() => void)[] = [];
      const spy = spyOn(gitApi, 'getGitGraphLog').mockImplementation((threadId) =>
        ResultAsync.fromSafePromise(
          new Promise((resolve) => {
            answers.push(() => resolve(page(threadId === 't1' ? 'one' : 'two')));
          }),
        ),
      );
      restore.push(() => spy.mockRestore());
      const onContextReset = vi.fn();
      const { result, rerender } = renderHook(
        ({ threadId, repositoryKey }) => {
          const filters = useGraphFilters();
          return useCommitGraphLog({
            visible: true,
            hasGitContext: true,
            effectiveThreadId: threadId,
            projectModeId: null,
            repositoryKey,
            contextProjectId: 'p1',
            filters,
            onContextReset,
          });
        },
        { initialProps: { threadId: 't1', repositoryKey: 'project:p1' } },
      );
      const answer = async () => {
        await waitFor(() => expect(answers).toHaveLength(1));
        await act(async () => answers.shift()?.());
        await waitFor(() => expect(result.current.logLoading).toBe(false));
      };
      await answer();
      const shown = result.current.entries;
      expect(shown).toHaveLength(2);
      rerender({ threadId: 't2', repositoryKey: repositoryOfNext });
      return { result, shown, onContextReset, answer };
    }

    // Regression: each switch dropped the commits and drew the same graph twice,
    // empty and then full.
    test('of the same repository keeps the commits and replaces only what differs', async () => {
      const { result, shown, onContextReset, answer } = await openThenMove('project:p1');
      expect(result.current.entries).toBe(shown);
      expect(onContextReset).toHaveBeenLastCalledWith(true);

      await answer();
      expect(result.current.logLoading).toBe(false);
      expect(result.current.entries[0].headBranch).toBe('two');
      expect(result.current.entries[1]).toBe(shown[1]);
    });

    test('of another repository shows none of the old commits', async () => {
      const { result, onContextReset, answer } = await openThenMove('thread:t2');
      expect(result.current.entries).toEqual([]);
      expect(onContextReset).toHaveBeenLastCalledWith(false);
      await answer();
      expect(result.current.entries).toHaveLength(2);
    });
  });
});

describe('sameCommitListRowProps', () => {
  const stat = (branch: string, linesAdded: number): BranchUncommittedStatsDTO => ({
    branch,
    worktreePath: `/wt/${branch}`,
    isCurrent: false,
    filesChanged: 1,
    linesAdded,
    linesDeleted: 0,
  });
  const shared = {} as Parameters<typeof sameCommitListRowProps>[0]['shared'];
  const onSelectHash = () => {};
  const rebaseEvents: never[] = [];
  function rowProps(
    entry: GraphEntry,
    stats: ReadonlyMap<string, BranchUncommittedStatsDTO>,
  ): Parameters<typeof sameCommitListRowProps>[0] {
    return {
      shared,
      onSelectHash,
      entry,
      graphRow: undefined,
      selected: false,
      avatarUrl: undefined,
      committerAvatarUrl: undefined,
      rebaseEvents,
      forkedFromRefLabel: null,
      parentLabel: null,
      unpushed: false,
      unpulled: false,
      transform: 0,
      rowHeight: 24,
      branchUncommittedStats: stats,
    };
  }
  const feat: GraphEntry = {
    hash: 'f1',
    shortHash: 'f1',
    author: 'Ada',
    authorEmail: 'ada@example.com',
    authoredAt: 1,
    committer: 'Ada',
    committerEmail: 'ada@example.com',
    committedAt: '2026-01-01T00:00:00.000Z',
    message: 'feat',
    body: '',
    parentHashes: [],
    refs: [{ name: 'feat', kind: 'local' }],
    headBranch: null,
  };

  test('a row stays when only another branch changes its uncommitted lines', () => {
    const before = new Map([
      ['feat', stat('feat', 2)],
      ['other', stat('other', 1)],
    ]);
    const otherMoved = new Map([
      ['feat', stat('feat', 2)],
      ['other', stat('other', 5)],
    ]);
    expect(sameCommitListRowProps(rowProps(feat, before), rowProps(feat, otherMoved))).toBe(true);
  });

  test("a row renders again when its own branch's lines or any other prop change", () => {
    const before = new Map([['feat', stat('feat', 2)]]);
    const featMoved = new Map([['feat', stat('feat', 3)]]);
    expect(sameCommitListRowProps(rowProps(feat, before), rowProps(feat, featMoved))).toBe(false);
    expect(
      sameCommitListRowProps(rowProps(feat, before), { ...rowProps(feat, before), selected: true }),
    ).toBe(false);
  });
});

describe('useBranchCheckouts', () => {
  // The stats are asked for once the graph shows a local branch to put them on.
  const entries: GraphEntry[] = [
    {
      hash: 'f1',
      shortHash: 'f1',
      author: 'Ada',
      authorEmail: 'ada@example.com',
      authoredAt: 1,
      committer: 'Ada',
      committerEmail: 'ada@example.com',
      committedAt: '2026-01-01T00:00:00.000Z',
      message: 'feat',
      body: '',
      parentHashes: [],
      refs: [{ name: 'feat', kind: 'local' }],
      headBranch: null,
    },
  ];

  test('new uncommitted numbers do not renew the props every row shares', async () => {
    let linesAdded = 2;
    const stats = spyOn(gitApi, 'projectBranchUncommittedStats').mockImplementation(() =>
      okAsync({
        stats: [
          {
            branch: 'feat',
            worktreePath: '/wt/feat',
            isCurrent: false,
            filesChanged: 1,
            linesAdded,
            linesDeleted: 0,
          },
        ],
      }),
    );
    const worktrees = spyOn(worktreesApi, 'listWorktrees').mockImplementation(() =>
      okAsync([{ path: '/wt/feat', branch: 'feat', commit: 'f1', isMain: false }]),
    );
    restore.push(
      () => stats.mockRestore(),
      () => worktrees.mockRestore(),
    );
    const refreshLog = () => {};
    const { result } = renderHook(() =>
      useBranchCheckouts({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: undefined,
        projectModeId: 'p1',
        remoteProjectId: 'p1',
        entries,
        refreshLog,
      }),
    );
    await waitFor(() =>
      expect(result.current.branchUncommittedStats.get('feat')?.linesAdded).toBe(2),
    );
    const shared = result.current.checkoutRowProps;

    linesAdded = 5;
    act(() => notifyUncommittedStatsChanged('p1', ['feat']));
    await waitFor(() =>
      expect(result.current.branchUncommittedStats.get('feat')?.linesAdded).toBe(5),
    );
    expect(result.current.checkoutRowProps).toBe(shared);
  });

  test('the graph and the Worktrees tool list the worktrees once, and once per change', async () => {
    const stats = spyOn(gitApi, 'projectBranchUncommittedStats').mockImplementation(() =>
      okAsync({ stats: [] }),
    );
    let branch = 'feat';
    const list = spyOn(worktreesApi, 'listWorktrees').mockImplementation(() =>
      okAsync([{ path: '/wt/feat', branch, commit: 'f1', isMain: false }]),
    );
    restore.push(
      () => stats.mockRestore(),
      () => list.mockRestore(),
    );
    const refreshLog = () => {};
    const openGraph = () =>
      renderHook(
        ({ entries }) =>
          useBranchCheckouts({
            visible: true,
            hasGitContext: true,
            effectiveThreadId: undefined,
            projectModeId: 'p1',
            remoteProjectId: 'p1',
            entries,
            refreshLog,
          }),
        { initialProps: { entries } },
      );
    const [{ result: graph, rerender }, { result: secondGraph }] = [openGraph(), openGraph()];
    const tool = renderHook(() => useProjectWorktrees('p1')).result;
    const picker = renderHook(() => useProjectWorktreeBranches('p1')).result;
    await waitFor(() => expect(tool.current.data).toHaveLength(1));
    expect([...graph.current.checkoutRowProps.worktreeBranches]).toEqual(['feat']);
    expect([...picker.current]).toEqual(['feat']);
    expect(list).toHaveBeenCalledTimes(1);

    // Both graphs hear that a ref moved.
    branch = 'other';
    act(() => notifyGitHistoryChanged('p1'));
    await waitFor(() => expect([...picker.current]).toEqual(['other']));
    expect([...secondGraph.current.checkoutRowProps.worktreeBranches]).toEqual(['other']);
    expect(list).toHaveBeenCalledTimes(2);

    // Moving between threads shows other branches and then the same ones again.
    const [feat] = entries;
    const withNew: GraphEntry[] = [
      ...entries,
      { ...feat, hash: 'n1', refs: [{ name: 'new', kind: 'local' }] },
    ];
    await act(async () => rerender({ entries: withNew }));
    expect(list).toHaveBeenCalledTimes(3);
    await act(async () => rerender({ entries }));
    await act(async () => rerender({ entries: withNew }));
    expect(list).toHaveBeenCalledTimes(3);
  });
});
