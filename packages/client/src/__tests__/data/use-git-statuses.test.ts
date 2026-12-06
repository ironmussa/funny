import { beforeEach, expect, mock, test, vi } from 'bun:test';

import type { GitStatusInfo } from '@funny/shared';
import { waitFor } from '@funny/test-kit';
import { act, renderHook } from '@testing-library/react';
import { okAsync } from 'neverthrow';

// Reading declares, and declaring asks: answer the bulk request here.
const getGitStatuses = (() => vi.fn(() => okAsync({ statuses: [] })))();
const actualLibApiGit = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualLibApiGit,
  gitApi: { ...actualLibApiGit.gitApi, getGitStatuses },
}));

import { useGitStatuses, useGitStatusForThread, useGitStatusMaps } from '@/data/git-status/hooks';
import { resetGitStatusScopes, resolveThreadScope } from '@/data/git-status/store';
import { seedGitStatus } from '@/data/git-status/testing';
import { buildThread } from '@/data/threads/testing';

function status(branchKey: string, dirtyFileCount: number): GitStatusInfo {
  return {
    threadId: 't1',
    branchKey,
    state: 'dirty',
    dirtyFileCount,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 0,
    linesDeleted: 0,
  };
}

test('keeps the same object until a listed thread status changes', () => {
  const threads = [buildThread({ id: 't1' })];
  const keys = { t1: 'p1:mine', other: 'p1:other' };
  seedGitStatus({
    statusByBranch: { 'p1:mine': status('p1:mine', 1), 'p1:other': status('p1:other', 1) },
    threadToBranchKey: keys,
  });
  const { result } = renderHook(() => useGitStatuses(threads));
  const first = result.current;
  expect(first.t1?.dirtyFileCount).toBe(1);

  // A thread outside this list changes: the caller keeps its object.
  act(() => {
    seedGitStatus({
      statusByBranch: { 'p1:mine': status('p1:mine', 1), 'p1:other': status('p1:other', 9) },
      threadToBranchKey: keys,
    });
  });
  expect(result.current).toBe(first);

  // The listed thread changes: a new object with the new status.
  act(() => {
    seedGitStatus({
      statusByBranch: { 'p1:mine': status('p1:mine', 4), 'p1:other': status('p1:other', 9) },
      threadToBranchKey: keys,
    });
  });
  expect(result.current).not.toBe(first);
  expect(result.current.t1?.dirtyFileCount).toBe(4);
});

beforeEach(() => {
  resetGitStatusScopes();
  getGitStatuses.mockClear();
});

// A virtual list builds a new array of the same rows on every render: handing
// out a new object each time re-rendered the list without end.
test('a new array of the same threads keeps the same object', () => {
  const thread = buildThread({ id: 't1' });
  const { result, rerender } = renderHook(() => useGitStatuses([thread]));
  const first = result.current;
  rerender();
  expect(result.current).toBe(first);
});

// Regression: views read statuses nothing had asked for, and showed them only
// while every loaded project was requested whole.
test('reading a list declares its threads while mounted, and asks for them', async () => {
  const threads = [
    buildThread({ id: 'a', projectId: 'px' }),
    buildThread({ id: 'b', projectId: 'px' }),
  ];
  const { unmount } = renderHook(() => useGitStatuses(threads));

  expect(resolveThreadScope('px')).toEqual(['a', 'b']);
  await waitFor(() =>
    expect(getGitStatuses).toHaveBeenCalledWith('px', expect.any(AbortSignal), ['a', 'b']),
  );

  unmount();
  expect(resolveThreadScope('px')).toBeNull();
});

test('a hidden list declares nothing', () => {
  renderHook(() => useGitStatuses([buildThread({ id: 'a', projectId: 'py' })], false));
  expect(resolveThreadScope('py')).toBeNull();
  expect(getGitStatuses).not.toHaveBeenCalled();
});

test('reading one row declares its thread', () => {
  const thread = buildThread({ id: 'solo', projectId: 'pz' });
  const { unmount } = renderHook(() => useGitStatusForThread(thread));
  expect(resolveThreadScope('pz')).toEqual(['solo']);
  unmount();
  expect(resolveThreadScope('pz')).toBeNull();
});

test('reading every status names the projects it needs whole', () => {
  const { rerender } = renderHook(({ whole }: { whole: string[] }) => useGitStatusMaps(whole), {
    initialProps: { whole: ['pw'] },
  });
  expect(resolveThreadScope('pw')).toBe('all');

  rerender({ whole: [] });
  expect(resolveThreadScope('pw')).toBeNull();
});
