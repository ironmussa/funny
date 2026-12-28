import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

let stashes: string[] = [];
const entries = () =>
  stashes.map((name, i) => ({
    index: `stash@{${i}}`,
    message: `On main: ${name}`,
    createdAt: name.length,
  }));

const gitApi = {
  stashList: vi.fn(() => okAsync({ entries: entries() })),
  stashDrop: vi.fn((_id: string, index: string) => {
    stashes.splice(Number(index), 1);
    return okAsync({ ok: true });
  }),
  stashShow: vi.fn((_id: string, index: string) =>
    okAsync({ files: [{ path: `${stashes[Number(index)]}.ts`, additions: 1, deletions: 0 }] }),
  ),
  stashFileDiff: vi.fn((_id: string, _index: string, path: string) => okAsync({ diff: path })),
};
const actual = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({ ...actual, gitApi: { ...actual.gitApi, ...gitApi } }));

const { useStashState } = await import('@/hooks/use-stash-state');
const { stashesMayHaveChanged } = await import('@/data/git/stashes');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');

function openStashTab(threadId: string, reviewSubTab: 'stash' | 'changes' = 'stash') {
  return renderHook(() =>
    useStashState({
      hasGitContext: true,
      effectiveThreadId: threadId,
      projectModeId: null,
      currentBranch: 'main',
      reviewPaneOpen: true,
      reviewSubTab,
    }),
  ).result;
}
const messages = (view: ReturnType<typeof openStashTab>) =>
  view.current.stashEntries.map((entry) => entry.message);

beforeEach(() => {
  vi.clearAllMocks();
  stashes = ['one'];
  installTestDataLayer('u1');
  seedProjectThreads({
    p1: [
      buildThread({ id: 'a', projectId: 'p1', mode: 'local', branch: 'main' }),
      buildThread({ id: 'w', projectId: 'p1', mode: 'worktree', branch: 'x', worktreePath: '/w' }),
    ],
  });
});
afterEach(() => resetTestDataLayer());

describe('the stash list', () => {
  test('a stash made in one view shows in another without a request of its own', async () => {
    const root = openStashTab('a');
    const worktree = openStashTab('w');
    await waitFor(() => expect(messages(root)).toEqual(['On main: one']));
    expect(messages(worktree)).toEqual(['On main: one']);
    expect(gitApi.stashList).toHaveBeenCalledTimes(1);

    stashes = ['second', 'one'];
    await act(() => root.current.refreshStashList());
    expect(messages(root)).toHaveLength(2);
    expect(messages(worktree)).toHaveLength(2);
    expect(gitApi.stashList).toHaveBeenCalledTimes(2);
  });

  test('is not asked for while the tab is hidden, until a stash is made there', async () => {
    const hidden = openStashTab('a', 'changes');
    await act(async () => {});
    expect(gitApi.stashList).not.toHaveBeenCalled();
    await act(() => hidden.current.refreshStashList());
    expect(gitApi.stashList).toHaveBeenCalledTimes(1);
    expect(messages(hidden)).toEqual(['On main: one']);
  });

  test('the selected position loads again when it names another stash', async () => {
    stashes = ['second', 'one'];
    const root = openStashTab('a');
    const worktree = openStashTab('w');
    await waitFor(() => expect(messages(root)).toHaveLength(2));
    act(() => root.current.setSelectedStashIndex('0'));
    await waitFor(() => expect(root.current.stashDialogDiff).toBe('second.ts'));

    await act(() => worktree.current.executeStashDrop({ threadId: 'w', projectModeId: null }, '0'));
    await waitFor(() => expect(root.current.stashDialogDiff).toBe('one.ts'));
    expect(root.current.stashFiles.map((file) => file.path)).toEqual(['one.ts']);
  });

  test('a list being read when a stash is dropped does not stand', async () => {
    const root = openStashTab('a');
    stashes = [];
    await act(() => stashesMayHaveChanged({ threadId: 'w', projectModeId: null }));
    expect(messages(root)).toEqual([]);
  });
});
