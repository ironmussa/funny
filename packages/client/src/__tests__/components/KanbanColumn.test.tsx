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
mock.module('@/data/git-status/hooks', () => ({
  useGitStatuses: (shown: Thread[]) => {
    asked.ids = shown.map((thread) => thread.id);
    return {};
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
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(10);

    scrollToEnd();
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(30);

    view.rerender(<KanbanColumn {...baseProps} search="new query" />);
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(10);

    view.rerender(<KanbanColumn {...baseProps} search="new query" highlightThreadId="thread-35" />);
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(36);
  });
  // Regression: the board asked the git status of every thread of every
  // project (20 whole-project requests to the runner) to show a few cards a column.
  test('asks the git status of the cards it shows, and of more as it pages', () => {
    render(<KanbanColumn {...baseProps} />);
    expect(asked.ids).toEqual(threads.slice(0, 10).map((thread) => thread.id));

    scrollToEnd();
    expect(asked.ids).toHaveLength(30);
  });

  test('asks the server for more once the loaded cards ran out', () => {
    const onLoadMore = vi.fn();
    const props = {
      ...baseProps,
      threads: threads.slice(0, 25),
      hasMoreOnServer: true,
      onLoadMore,
    };
    render(<KanbanColumn {...props} />);
    expect(screen.getByTestId('kanban-column-backlog')).toHaveTextContent('(25+)');

    scrollToEnd();
    expect(screen.getAllByTestId('kanban-test-card')).toHaveLength(25);
    expect(onLoadMore).not.toHaveBeenCalled();

    intersectionCallbacks = intersectionCallbacks.slice(-1);
    scrollToEnd();
    expect(onLoadMore).toHaveBeenCalledWith('backlog');
  });

  test('a column with no loaded card still loads the ones the server has', () => {
    const onLoadMore = vi.fn();
    render(<KanbanColumn {...baseProps} threads={[]} hasMoreOnServer onLoadMore={onLoadMore} />);
    scrollToEnd();
    expect(onLoadMore).toHaveBeenCalledWith('backlog');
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
