/**
 * A thread search must not page in every thread: with few matches the end of
 * the list is always visible, so the list asked for page after page and its
 * Loading row blinked until all threads were loaded.
 */
import { describe, expect, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';

import { useLoadMoreServerThreads } from '@/components/all-threads/use-load-more-server-threads';
import { buildProject } from '@/data/projects/testing';
import { buildThread } from '@/data/threads/testing';
import { useVirtualListPagination } from '@/hooks/use-virtual-list-pagination';

const PAGE = 50;
const TOTAL = 650;
const projects = [buildProject({ id: 'p1' })];

/** The list as the page wires it: one visible match, pages loaded on reaching the end. */
function useSearchList(searchActive: boolean, loadMoreThreads: (projectId: string) => void) {
  const [loaded, setLoaded] = useState(PAGE);
  const threadsByProject = {
    p1: Array.from({ length: loaded }, (_, i) => buildThread({ id: `t${i}` })),
  };
  const { hasMoreServerThreads, loadingMore, handleLoadMore } = useLoadMoreServerThreads({
    scratchOnlyFilter: false,
    projectFilter: null,
    projects,
    threadsByProject,
    totalsByProject: { p1: TOTAL },
    loadMoreThreads: async (projectId: string) => {
      loadMoreThreads(projectId);
      setLoaded((n) => Math.min(TOTAL, n + PAGE));
    },
    showArchived: false,
    searchActive,
  });
  // The search keeps one row: it is the last one, and it is visible.
  const [virtualItems] = useState([{ index: 0 }]);
  useVirtualListPagination(virtualItems, 1, hasMoreServerThreads, loadingMore, handleLoadMore);
  return hasMoreServerThreads;
}

async function settle() {
  for (let i = 0; i < 30; i++) await act(async () => {});
}

describe('useLoadMoreServerThreads', () => {
  test('a search text stops the list from chaining page loads', async () => {
    const loadMoreThreads = vi.fn();
    const view = renderHook(() => useSearchList(true, loadMoreThreads));
    await settle();
    expect(view.result.current).toBe(false);
    expect(loadMoreThreads).not.toHaveBeenCalled();
  });

  test('without a search, reaching the end still loads the next page', async () => {
    const loadMoreThreads = vi.fn();
    renderHook(() => useSearchList(false, loadMoreThreads));
    await settle();
    expect(loadMoreThreads).toHaveBeenCalled();
  });
});
