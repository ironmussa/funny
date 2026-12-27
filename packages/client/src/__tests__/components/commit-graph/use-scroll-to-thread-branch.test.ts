import { afterEach, describe, expect, test, vi } from 'bun:test';

import { renderHook } from '@testing-library/react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';
import { useScrollToThreadBranch } from '@/components/commit-graph/use-scroll-to-thread-branch';

const realMatchMedia = window.matchMedia;

function setReducedMotion(reduced: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    ...realMatchMedia.call(window, query),
    matches: reduced,
  }));
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
});

function commit(hash: string, branch: string): GraphEntry {
  return {
    hash,
    shortHash: hash,
    author: 'a',
    authorEmail: 'a@x',
    authoredAt: 0,
    committer: 'a',
    committerEmail: 'a@x',
    committedAt: '2026-01-01T00:00:00.000Z',
    message: hash,
    body: '',
    parentHashes: [],
    refs: [{ name: branch, kind: 'local' }],
    headBranch: null,
  };
}

const ENTRIES = [commit('m', 'master'), commit('x', 'other'), commit('f', 'fix')];

interface Shown {
  threadId?: string;
  threadBranch: string | null;
  entries: GraphEntry[];
  visible: boolean;
}

function renderScroll(initialProps: Shown) {
  const scrollToIndex = vi.fn();
  const virtualizer = { scrollToIndex };
  const { rerender } = renderHook(
    (props: Shown) => useScrollToThreadBranch({ ...props, threadId: props.threadId, virtualizer }),
    { initialProps },
  );
  return { scrollToIndex, rerender };
}

const onMaster: Shown = {
  threadId: 't1',
  threadBranch: 'master',
  entries: ENTRIES,
  visible: true,
};
const onFix: Shown = { ...onMaster, threadId: 't2', threadBranch: 'fix' };

describe('useScrollToThreadBranch', () => {
  test("opens at the branch in one step, then glides to the next thread's", () => {
    setReducedMotion(false);
    const { scrollToIndex, rerender } = renderScroll({ ...onMaster, entries: [] });
    expect(scrollToIndex).not.toHaveBeenCalled();

    rerender(onMaster);
    expect(scrollToIndex).toHaveBeenLastCalledWith(0, { align: 'center', behavior: 'auto' });

    rerender(onFix);
    expect(scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center', behavior: 'smooth' });
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
  });

  test('does not glide in a tab that was hidden when the thread changed', () => {
    setReducedMotion(false);
    const { scrollToIndex, rerender } = renderScroll(onMaster);
    rerender({ ...onMaster, visible: false });
    rerender({ ...onFix, visible: false });
    rerender(onFix);
    expect(scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center', behavior: 'auto' });
  });

  test('moves in one step for a user who asked for less motion', () => {
    setReducedMotion(true);
    const { scrollToIndex, rerender } = renderScroll(onMaster);
    rerender(onFix);
    expect(scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'center', behavior: 'auto' });
  });

  test('leaves the scroll alone while the same thread stays open', () => {
    setReducedMotion(false);
    const { scrollToIndex, rerender } = renderScroll(onMaster);
    rerender({ ...onMaster, entries: [commit('n', 'new'), ...ENTRIES] });
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
  });
});
