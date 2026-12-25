import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import {
  branchTips,
  mergeStats,
  useBranchDiffStats,
} from '@/components/commit-graph/use-branch-diff-stats';
import { api } from '@/lib/api';
import type { GraphBranchSummary } from '@/lib/graph-refs';

function summary(branch: string, localHash?: string, remoteHash?: string): GraphBranchSummary {
  return {
    branch,
    localHash,
    remoteHash,
    isCurrent: false,
    ahead: 0,
    behind: 0,
    state: 'synced',
    primaryAction: 'none',
  };
}

const stats = (tip: string, linesAdded = 1) => ({
  tip,
  filesChanged: 1,
  linesAdded,
  linesDeleted: 0,
});

const restore: Array<() => void> = [];
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

describe('branchTips', () => {
  test('names the local and the remote tip of each branch once, and never the stash', () => {
    expect(
      branchTips([
        summary('ahead', 'c', 'b'),
        summary('synced', 'a', 'a'),
        summary('remote-only', undefined, 'd'),
        summary('refs/stash', 'e'),
      ]),
    ).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('mergeStats', () => {
  const prev = new Map([
    ['a', stats('a')],
    ['b', stats('b')],
  ]);

  test('an answer with the same numbers keeps the map', () => {
    expect(mergeStats(prev, ['a', 'b'], [stats('a'), stats('b')])).toBe(prev);
  });

  test('replaces and removes only the tips asked', () => {
    const next = mergeStats(prev, ['a'], []);
    expect([...next.keys()]).toEqual(['b']);
    expect(next.get('b')).toBe(prev.get('b'));
    expect(mergeStats(prev, ['b'], [stats('b', 9)]).get('b')?.linesAdded).toBe(9);
  });
});

describe('useBranchDiffStats', () => {
  test('keeps what is shown while new branches load, and drops it for another repository', async () => {
    const request = spyOn(api, 'projectBranchDiffStats').mockImplementation((_id, tips) =>
      okAsync({ stats: tips.map((tip) => stats(tip)) }),
    );
    restore.push(() => request.mockRestore());
    const { result, rerender } = renderHook(
      ({ repo, summaries }: { repo: string; summaries: GraphBranchSummary[] }) =>
        useBranchDiffStats({
          visible: true,
          hasGitContext: true,
          effectiveThreadId: undefined,
          projectModeId: repo,
          repositoryKey: repo,
          summaries,
        }),
      { initialProps: { repo: 'p1', summaries: [summary('one', 'a')] } },
    );
    await waitFor(() => expect(result.current.has('a')).toBe(true));
    const first = result.current.get('a');

    rerender({ repo: 'p1', summaries: [summary('one', 'a'), summary('two', 'b')] });
    expect(result.current.get('a')).toBe(first);
    await waitFor(() => expect(result.current.has('b')).toBe(true));
    expect(result.current.get('a')).toBe(first);

    rerender({ repo: 'p2', summaries: [] });
    expect(result.current.size).toBe(0);
  });

  test('asks for more tips than a request takes in several', async () => {
    const request = spyOn(api, 'projectBranchDiffStats').mockImplementation((_id, tips) =>
      okAsync({ stats: tips.map((tip) => stats(tip)) }),
    );
    restore.push(() => request.mockRestore());
    const summaries = Array.from({ length: 150 }, (_, i) => summary(`b${i}`, `h${i}`));
    const { result } = renderHook(() =>
      useBranchDiffStats({
        visible: true,
        hasGitContext: true,
        effectiveThreadId: undefined,
        projectModeId: 'p1',
        repositoryKey: 'p1',
        summaries,
      }),
    );
    await waitFor(() => expect(result.current.size).toBe(150));
    expect(request.mock.calls.map(([, tips]) => tips.length)).toEqual([100, 50]);
  });
});
