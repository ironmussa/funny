import { beforeEach, expect, mock, test, vi } from 'bun:test';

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

import { fetchForProject, markGitStatusStale } from '@/data/git/actions';
import {
  useGitStatuses,
  useGitStatusForThread,
  useGitStatusLookup,
  useOpenThreadGitStatus,
} from '@/data/git/hooks';
import { resetGitStatusScopes, resolveThreadScope } from '@/data/git/scopes';
import { seedGitStatus } from '@/data/git/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

const changed = (dirtyFileCount: number) => ({ state: 'dirty' as const, dirtyFileCount });

test('keeps the same object until a listed thread status changes', () => {
  const mine = buildThread({ id: 't1', mode: 'worktree', worktreePath: '/wt/mine' });
  const other = buildThread({ id: 'other', mode: 'worktree', worktreePath: '/wt/other' });
  const threads = [mine];
  seedGitStatus([
    [mine, changed(1)],
    [other, changed(1)],
  ]);
  const { result } = renderHook(() => useGitStatuses(threads));
  const first = result.current;
  expect(first.t1?.dirtyFileCount).toBe(1);

  // A thread outside this list changes: the caller keeps its object.
  act(() => {
    seedGitStatus([
      [mine, changed(1)],
      [other, changed(9)],
    ]);
  });
  expect(result.current).toBe(first);

  // The listed thread changes: a new object with the new status.
  act(() => {
    seedGitStatus([
      [mine, changed(4)],
      [other, changed(9)],
    ]);
  });
  expect(result.current).not.toBe(first);
  expect(result.current.t1?.dirtyFileCount).toBe(4);
});

// The list, the prompt's powerline and the Changes tool show the open thread
// at once: it used to be asked for with its project and again by its id.
test('a list and two views of the open thread make one request', async () => {
  const threads = [
    buildThread({ id: 'a', projectId: 'pq', branch: 'main' }),
    buildThread({ id: 'b', projectId: 'pq', branch: 'dev' }),
  ];
  seedProjectThreads({ pq: threads });
  renderHook(() => {
    useOpenThreadGitStatus('a');
    useGitStatuses(threads);
    useOpenThreadGitStatus('a');
  });
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
  expect(getGitStatuses.mock.calls.map((call: unknown[]) => call[2])).toEqual([['a', 'b']]);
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

test("a sandbox is not named in its project's request", () => {
  const box = buildThread({ id: 'box', projectId: 'pb', runtime: 'sandbox', sessionId: 's' });
  renderHook(() => useGitStatuses([box, buildThread({ id: 'a', projectId: 'pb' })]));
  expect(resolveThreadScope('pb')).toEqual(['a']);
});

test('a hidden list declares nothing', () => {
  renderHook(() => useGitStatuses([buildThread({ id: 'a', projectId: 'py' })], false));
  expect(resolveThreadScope('py')).toBeNull();
  expect(getGitStatuses).not.toHaveBeenCalled();
});

// Nobody asked while it was hidden, so what it kept can be old.
test('a list shown again asks for what became stale while it was hidden', async () => {
  const threads = [buildThread({ id: 'a', projectId: 'pr' })];
  seedGitStatus([[threads[0], changed(1)]]);
  const { rerender } = renderHook(({ visible }) => useGitStatuses(threads, visible), {
    initialProps: { visible: true },
  });
  await act(() => fetchForProject('pr'));
  getGitStatuses.mockClear();

  rerender({ visible: false });
  markGitStatusStale(['pr']);
  await act(() => fetchForProject('pr'));
  expect(getGitStatuses).not.toHaveBeenCalled();

  rerender({ visible: true });
  await waitFor(() => expect(getGitStatuses).toHaveBeenCalledTimes(1));

  // Hidden and shown with a fresh answer: nothing more to ask.
  await act(() => fetchForProject('pr'));
  rerender({ visible: false });
  rerender({ visible: true });
  await act(() => fetchForProject('pr'));
  expect(getGitStatuses).toHaveBeenCalledTimes(1);
});

test('reading one row declares its thread', () => {
  const thread = buildThread({ id: 'solo', projectId: 'pz' });
  const { unmount } = renderHook(() => useGitStatusForThread(thread));
  expect(resolveThreadScope('pz')).toEqual(['solo']);
  unmount();
  expect(resolveThreadScope('pz')).toBeNull();
});

test('reading every status names the projects it needs whole', () => {
  const { rerender } = renderHook(({ whole }: { whole: string[] }) => useGitStatusLookup(whole), {
    initialProps: { whole: ['pw'] },
  });
  expect(resolveThreadScope('pw')).toBe('all');

  rerender({ whole: [] });
  expect(resolveThreadScope('pw')).toBeNull();
});
