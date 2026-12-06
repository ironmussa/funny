import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { Thread } from '@funny/shared';
import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { act, render, screen } from '@testing-library/react';

import { KanbanColumn } from '@/components/kanban/KanbanColumn';
import { buildThread } from '@/data/threads/testing';

mock.module('@atlaskit/pragmatic-drag-and-drop-auto-scroll/element', () => ({
  autoScrollForElements: () => vi.fn(),
}));
mock.module('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  dropTargetForElements: () => vi.fn(),
}));
mock.module('@/components/kanban/AddThreadButton', () => ({
  AddThreadButton: () => null,
}));
mock.module('@/components/kanban/KanbanCard', () => ({
  KanbanCard: ({ thread }: { thread: Thread }) => (
    <div data-testid="kanban-test-card">{thread.id}</div>
  ),
}));

// The threads the column asked the git status of, as of its last render.
const asked = ((): { ids: string[] } => ({ ids: [] }))();
mock.module('@/hooks/use-git-status-scope', () => ({
  useVisibleGitStatus: (shown: Thread[]) => {
    asked.ids = shown.map((thread) => thread.id);
  },
}));

const threads = Array.from({ length: 45 }, (_, index) =>
  buildThread({ id: `thread-${index}`, projectId: 'project-1' }),
);

const baseProps = {
  stage: 'backlog' as const,
  threads,
  onDelete: vi.fn(),
  onArchive: vi.fn(),
  projectId: 'project-1',
  projects: [],
  onAddThread: vi.fn(),
  statusByThread: {},
};

/** Observers the load-more sentinel created; `scrollToEnd` reports it in view. */
let intersectionCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
function scrollToEnd() {
  act(() => {
    for (const callback of intersectionCallbacks) callback([{ isIntersecting: true }]);
  });
}

describe('KanbanColumn pagination', () => {
  beforeEach(() => {
    intersectionCallbacks = [];
    stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          intersectionCallbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => unstubAllGlobals());

  test('resets pagination for a new search and expands to a highlighted thread', () => {
    const view = render(<KanbanColumn {...baseProps} />);
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(20);

    scrollToEnd();
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(40);

    view.rerender(<KanbanColumn {...baseProps} search="new query" />);
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(20);

    view.rerender(<KanbanColumn {...baseProps} search="new query" highlightThreadId="thread-35" />);
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(36);
  });
  // Regression: the board asked the git status of every thread of every
  // project (20 whole-project requests to the runner) to show 20 cards a column.
  test('asks the git status of the cards it shows, and of more as it pages', () => {
    render(<KanbanColumn {...baseProps} />);
    expect(asked.ids).toEqual(threads.slice(0, 20).map((thread) => thread.id));

    scrollToEnd();
    expect(asked.ids).toHaveLength(40);
  });

  test('passes search settings to a custom card renderer', () => {
    const card = vi.fn(({ thread }: { thread: Thread; caseSensitive?: boolean }) => (
      <div>{thread.id}</div>
    ));
    render(
      <KanbanColumn
        {...baseProps}
        threads={[threads[0]]}
        search="Exact"
        caseSensitive
        cardComponent={card}
      />,
    );
    expect(card.mock.calls[0]?.[0]).toMatchObject({
      thread: threads[0],
      search: 'Exact',
      caseSensitive: true,
      stage: 'backlog',
    });
  });
});
