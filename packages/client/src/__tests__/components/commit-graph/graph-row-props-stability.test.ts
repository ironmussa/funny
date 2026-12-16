import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useBranchCleanupContext } from '@/components/commit-graph/use-branch-cleanup-context';
import { useBranchUncommittedStats } from '@/components/commit-graph/use-branch-uncommitted-stats';
import { useCommitGraphLog } from '@/components/commit-graph/use-commit-graph-log';
import { useGraphFilters } from '@/components/commit-graph/use-graph-filters';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { api } from '@/lib/api';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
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
    const spy = spyOn(api, 'projectBranchUncommittedStats').mockImplementation(() =>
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
    const { result, rerender } = renderHook(
      ({ linesAdded }) =>
        useBranchUncommittedStats({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: undefined,
          projectModeId: 'p1',
          status: { state: 'dirty', dirtyFileCount: 1, linesAdded, linesDeleted: 0 },
          summaries,
        }),
      { initialProps: { linesAdded: 2 } },
    );
    await waitFor(() => expect(result.current.get('feat')?.linesAdded).toBe(2));
    const first = result.current;

    rerender({ linesAdded: 3 });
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
    const spy = spyOn(api, 'projectGitGraphLog').mockImplementation(() =>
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
});
