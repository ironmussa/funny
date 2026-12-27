import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { removeThreadFromGrid } from '@/components/live-columns/grid-thread-opener';
import { buildThreadWithMessages, withThreadIndex } from '@/data/threads/testing';
import { useThreadHistoryTracker } from '@/hooks/use-thread-history-tracker';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

function track(route: string) {
  renderHook(() => useThreadHistoryTracker(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
    ),
  });
}

function selectColumn(threadId: string | null) {
  act(() => useUIStore.getState().setGridSelectedThreadId(threadId));
}

const history = () => useThreadHistoryStore.getState();
const visited = () => history().past.map((entry) => entry.threadId);

beforeEach(() => {
  history().clear();
  const rows = ['a', 'b', 'c'].map((id) => buildThreadWithMessages({ id, projectId: 'p1' }));
  useThreadStore.setState(
    withThreadIndex({
      threadsById: Object.fromEntries(rows.map((row) => [row.id, row])),
      threadIdsByProject: { p1: ['a', 'b', 'c'] },
    }),
  );
});

afterEach(() => {
  selectColumn(null);
  history().clear();
});

describe('useThreadHistoryTracker', () => {
  test('records the columns selected in the grid, which no URL names', () => {
    track('/threads');
    selectColumn('a');
    selectColumn('b');

    expect(history().past).toEqual([
      { threadId: 'a', projectId: 'p1' },
      { threadId: 'b', projectId: 'p1' },
    ]);
  });

  test('walking back keeps the way forward', () => {
    track('/threads');
    selectColumn('a');
    selectColumn('b');

    const previous = history().goBack();
    selectColumn(previous?.threadId ?? null);

    expect(visited()).toEqual(['a']);
    expect(history().goForward()?.threadId).toBe('b');
  });

  test('records the thread the URL names, before its row is loaded', () => {
    track('/projects/p9/threads/not-loaded');
    expect(history().past).toEqual([{ threadId: 'not-loaded', projectId: 'p9' }]);
  });

  test('records a scratch thread as one', () => {
    track('/scratch/s1');
    expect(history().past).toEqual([{ threadId: 's1', projectId: '', isScratch: true }]);
  });

  test('a deleted thread leaves the history, and its neighbors do not repeat', () => {
    track('/threads');
    for (const id of ['a', 'b', 'a', 'c']) selectColumn(id);

    act(() => removeThreadFromGrid('b'));

    expect(visited()).toEqual(['a', 'c']);
  });
});
