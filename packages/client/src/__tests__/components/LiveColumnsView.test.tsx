import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { useEffect } from 'react';

import {
  GRID_COLS_KEY,
  GRID_ROWS_KEY,
  MAX_GRID_COLS,
} from '@/components/live-columns/grid-constants';
import {
  newThreadInGrid,
  openThreadInGrid,
  openThreadInNewGridColumn,
} from '@/components/live-columns/grid-thread-opener';
import { GRID_CELLS_KEY } from '@/lib/grid-storage';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

const mountCounts = new Map<string, number>();
const unmountCounts = new Map<string, number>();

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/live-columns/ThreadColumn', () => ({
  ThreadColumn: ({
    threadId,
    cellIndex,
    alone,
    onRemove,
  }: {
    threadId: string;
    cellIndex: number;
    alone?: boolean;
    onRemove?: (cellIndex: number) => void;
  }) => {
    useEffect(() => {
      mountCounts.set(threadId, (mountCounts.get(threadId) ?? 0) + 1);
      return () => {
        unmountCounts.set(threadId, (unmountCounts.get(threadId) ?? 0) + 1);
      };
    }, [threadId]);

    return (
      <div data-testid={`mock-thread-column-${threadId}`} data-alone={alone ? 'true' : 'false'}>
        <span>{threadId}</span>
        <button
          type="button"
          data-testid={`mock-remove-${threadId}`}
          onClick={() => onRemove?.(cellIndex)}
        >
          Remove
        </button>
      </div>
    );
  },
}));

interface EmptyCellProps {
  cellIndex: number;
  onCreated: (threadId: string) => void;
  onSeeded: (threadId: string) => void;
  onCreateFailed: (threadId: string, prompt: string, projectId: string | null) => void;
  initialProjectId?: string;
  initialPrompt?: string;
  initialWorktree?: boolean;
}
const emptyCells = new Map<number, EmptyCellProps>();

mock.module('@/components/live-columns/EmptyGridCell', () => ({
  EmptyGridCell: (props: EmptyCellProps) => {
    emptyCells.set(props.cellIndex, props);
    return (
      <div
        data-testid={`mock-empty-cell-${props.cellIndex}`}
        data-project={props.initialProjectId ?? ''}
        data-prompt={props.initialPrompt ?? ''}
        data-worktree={String(props.initialWorktree ?? false)}
      />
    );
  },
}));

mock.module('@/components/live-columns/ProjectPickerDialog', () => ({
  ProjectPickerDialog: () => null,
}));

mock.module('@/components/ImageLightbox', () => ({
  ImageLightbox: () => null,
}));

mock.module('@/data/git/actions', () => ({
  fetchForThread: () => {},
  fetchForProject: () => {},
  refreshScopedProjects: () => {},
  refreshGitStatus: () => {},
  fetchProjectStatus: () => {},
  ensureStatusForThreads: () => {},
  applyGitStatusEvent: () => {},
  markGitStatusStale: () => {},
  applyPRMetadata: () => {},
}));

const { LiveColumnsView } = await import('@/components/LiveColumnsView');

describe('LiveColumnsView', () => {
  beforeEach(() => {
    mountCounts.clear();
    unmountCounts.clear();
    emptyCells.clear();
    localStorage.clear();
    useUIStore.setState({ gridSelectedThreadId: null });
  });

  test('a new grid is a single cell', () => {
    renderWithProviders(<LiveColumnsView />);

    expect([...emptyCells.keys()]).toEqual([0]);
  });

  // The default was 2 × 2 and was not saved: its threads must not disappear.
  test('a grid whose size was never saved keeps every thread it holds', () => {
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '3': 't4' }));

    renderWithProviders(<LiveColumnsView />);

    expect(screen.getByTestId('mock-thread-column-t1')).toBeDefined();
    expect(screen.getByTestId('mock-thread-column-t4')).toBeDefined();
    expect([...emptyCells.keys()].sort()).toEqual([1, 2]);
  });

  test('closing a column rearranges remaining columns without remounting their threads', () => {
    localStorage.setItem(GRID_COLS_KEY, '3');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '1': 't2', '2': 't3' }));

    renderWithProviders(<LiveColumnsView />);

    expect(screen.getByTestId('mock-thread-column-t1')).toBeDefined();
    expect(screen.getByTestId('mock-thread-column-t2')).toBeDefined();
    expect(screen.getByTestId('mock-thread-column-t3')).toBeDefined();
    expect(mountCounts.get('t1')).toBe(1);
    expect(mountCounts.get('t2')).toBe(1);
    expect(mountCounts.get('t3')).toBe(1);

    // Close the leftmost column (t1). t2 and t3 shift left into grid-col-0 and grid-col-1.
    fireEvent.click(screen.getByTestId('mock-remove-t1'));

    expect(screen.queryByTestId('mock-thread-column-t1')).toBeNull();
    expect(screen.getByTestId('mock-thread-column-t2')).toBeDefined();
    expect(screen.getByTestId('mock-thread-column-t3')).toBeDefined();

    // Only t1 should have unmounted; t2 and t3 must stay mounted (no refetch/reset).
    expect(unmountCounts.get('t1')).toBe(1);
    expect(unmountCounts.get('t2') ?? 0).toBe(0);
    expect(unmountCounts.get('t3') ?? 0).toBe(0);
    expect(mountCounts.get('t2')).toBe(1);
    expect(mountCounts.get('t3')).toBe(1);
  });

  test('closing the focused thread focuses the next one, closing another keeps the focus', () => {
    localStorage.setItem(GRID_COLS_KEY, '3');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '1': 't2', '2': 't3' }));
    useUIStore.setState({ gridSelectedThreadId: 't2' });
    renderWithProviders(<LiveColumnsView />);
    const selected = () => useUIStore.getState().gridSelectedThreadId;

    fireEvent.click(screen.getByTestId('mock-remove-t1'));
    expect(selected()).toBe('t2');
    fireEvent.click(screen.getByTestId('mock-remove-t2'));
    expect(selected()).toBe('t3');
    fireEvent.click(screen.getByTestId('mock-remove-t3'));
    expect(selected()).toBeNull();
  });

  test('a column is alone only while it is the only thread in the grid (no open flash)', () => {
    localStorage.setItem(GRID_COLS_KEY, '2');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1' }));

    renderWithProviders(<LiveColumnsView />);
    expect(screen.getByTestId('mock-thread-column-t1').dataset.alone).toBe('true');

    act(() => {
      openThreadInNewGridColumn('t2');
    });
    expect(screen.getByTestId('mock-thread-column-t1').dataset.alone).toBe('false');
    expect(screen.getByTestId('mock-thread-column-t2').dataset.alone).toBe('false');
  });

  test('Alt+click in the thread list appends a column instead of replacing the first', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1' }));

    renderWithProviders(<LiveColumnsView />);
    act(() => {
      expect(openThreadInNewGridColumn('t2')).toBe(true);
    });

    expect(screen.getByTestId('grid-col-0')).toContainElement(
      screen.getByTestId('mock-thread-column-t1'),
    );
    expect(screen.getByTestId('grid-col-1')).toContainElement(
      screen.getByTestId('mock-thread-column-t2'),
    );
    expect(useUIStore.getState().gridSelectedThreadId).toBe('t2');
  });

  // Regression: a click replaced the first column's thread whatever the grid held.
  test('a click in the thread list adds a column when the grid has several', () => {
    localStorage.setItem(GRID_COLS_KEY, '2');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '1': 't2' }));
    renderWithProviders(<LiveColumnsView />);

    act(() => {
      openThreadInGrid('t3');
    });
    for (const [col, id] of ['t1', 't2', 't3'].entries()) {
      expect(screen.getByTestId(`grid-col-${col}`)).toContainElement(
        screen.getByTestId(`mock-thread-column-${id}`),
      );
    }
    expect(useUIStore.getState().gridSelectedThreadId).toBe('t3');
    expect(localStorage.getItem(GRID_COLS_KEY)).toBe('3');

    // Already in the grid: selected where it is.
    act(() => {
      openThreadInGrid('t1');
    });
    expect(screen.queryByTestId('grid-col-3')).toBeNull();
    expect(useUIStore.getState().gridSelectedThreadId).toBe('t1');
  });

  test('a click in the thread list replaces the thread of a single column', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1' }));
    renderWithProviders(<LiveColumnsView />);

    act(() => {
      openThreadInGrid('t2');
    });
    expect(screen.queryByTestId('mock-thread-column-t1')).toBeNull();
    expect(screen.getByTestId('grid-col-0')).toContainElement(
      screen.getByTestId('mock-thread-column-t2'),
    );
    expect(screen.queryByTestId('grid-col-1')).toBeNull();
  });

  test('a grid at the picker largest size still takes a new thread in another column', () => {
    localStorage.setItem(GRID_COLS_KEY, String(MAX_GRID_COLS));
    localStorage.setItem(GRID_ROWS_KEY, '1');

    renderWithProviders(<LiveColumnsView />);

    let result = { shown: false } as ReturnType<typeof newThreadInGrid>;
    act(() => {
      result = newThreadInGrid('p1');
    });
    expect(result).toEqual({ shown: true, cellIndex: MAX_GRID_COLS });
    expect(screen.getByTestId(`mock-empty-cell-${MAX_GRID_COLS}`).dataset.project).toBe('p1');

    act(() => {
      openThreadInNewGridColumn('t2');
    });
    expect(screen.getByTestId(`grid-col-${MAX_GRID_COLS + 1}`)).toContainElement(
      screen.getByTestId('mock-thread-column-t2'),
    );
  });

  test('with no thread selected, a project picked in the command palette composes in a new column', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');

    const { unmount } = renderWithProviders(<LiveColumnsView />);

    let result = { shown: false } as ReturnType<typeof newThreadInGrid>;
    act(() => {
      result = newThreadInGrid('p1');
    });

    expect(result).toEqual({ shown: true, cellIndex: 1 });
    expect(screen.getByTestId('mock-empty-cell-0')).toBeDefined();
    expect(screen.getByTestId('mock-empty-cell-1')).toBeDefined();

    unmount();
    expect(newThreadInGrid('p1')).toEqual({ shown: false });
  });

  // Regression: a project left out of the picked projects composed in a column
  // the scope hid at once, so picking it seemed to do nothing.
  test('a project picked outside the picked projects joins them, and its column shows', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    useSidebarProjectStore.setState({ projectIds: ['p0'] });
    try {
      renderWithProviders(<LiveColumnsView />);
      act(() => {
        newThreadInGrid('p1');
      });
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p0', 'p1']);
      expect(screen.getByTestId('mock-empty-cell-1')).toBeDefined();
    } finally {
      useSidebarProjectStore.setState({ projectIds: [] });
    }
  });

  test('a project picked in the command palette composes in place of the selected column thread', () => {
    localStorage.setItem(GRID_COLS_KEY, '2');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '1': 't2' }));

    renderWithProviders(<LiveColumnsView />);
    act(() => {
      useUIStore.setState({ gridSelectedThreadId: 't2' });
    });

    let result = { shown: false } as ReturnType<typeof newThreadInGrid>;
    act(() => {
      result = newThreadInGrid('p1');
    });

    expect(result).toEqual({ shown: true, cellIndex: 1 });
    expect(screen.getByTestId('mock-thread-column-t1')).toBeDefined();
    expect(screen.queryByTestId('mock-thread-column-t2')).toBeNull();
    expect(screen.getByTestId('mock-empty-cell-1')).toBeDefined();
    expect(screen.queryByTestId('mock-empty-cell-2')).toBeNull();
  });

  test('a thread that starts with a prompt takes a new column and keeps the selected thread', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1' }));
    renderWithProviders(<LiveColumnsView />);
    act(() => {
      newThreadInGrid('p1', 'Fix GitHub issue #1', true);
    });
    expect(screen.getByTestId('mock-thread-column-t1')).toBeDefined();
    const cell = screen.getByTestId('mock-empty-cell-1');
    expect(cell.getAttribute('data-project')).toBe('p1');
    expect(cell.getAttribute('data-prompt')).toBe('Fix GitHub issue #1');
    expect(cell.getAttribute('data-worktree')).toBe('true');
  });

  describe('a thread sent from a cell (optimistic-thread-create)', () => {
    const ID = 'V1StGXR8_Z5jdHi6B-myT';

    function renderOneCell() {
      localStorage.setItem(GRID_COLS_KEY, '1');
      localStorage.setItem(GRID_ROWS_KEY, '1');
      renderWithProviders(<LiveColumnsView />);
      const cell = emptyCells.get(0);
      if (!cell) throw new Error('no empty cell rendered');
      return cell;
    }

    test('the cell shows the column at the send, and the answer does not remount it', () => {
      const cell = renderOneCell();
      act(() => cell.onSeeded(ID));

      // Compose → column in one render: no intermediate view.
      expect(screen.getByTestId(`mock-thread-column-${ID}`)).toBeDefined();
      expect(screen.queryByTestId('mock-empty-cell-0')).toBeNull();
      expect(useUIStore.getState().gridSelectedThreadId).toBe(ID);

      act(() => cell.onCreated(ID));
      expect(mountCounts.get(ID)).toBe(1);
      expect(unmountCounts.get(ID) ?? 0).toBe(0);
    });

    test('a failed create gives the cell back its compose form with the prompt and project', () => {
      const cell = renderOneCell();
      act(() => cell.onSeeded(ID));
      act(() => cell.onCreateFailed(ID, 'Fix the login bug', 'p1'));

      expect(screen.queryByTestId(`mock-thread-column-${ID}`)).toBeNull();
      const empty = screen.getByTestId('mock-empty-cell-0');
      expect(empty.getAttribute('data-prompt')).toBe('Fix the login bug');
      expect(empty.getAttribute('data-project')).toBe('p1');
      expect(useUIStore.getState().gridSelectedThreadId).toBeNull();
    });

    test('a runner that chose another id: the returned thread takes the cell', () => {
      const cell = renderOneCell();
      act(() => cell.onSeeded(ID));
      act(() => cell.onCreated('runner-minted'));

      expect(screen.queryByTestId(`mock-thread-column-${ID}`)).toBeNull();
      expect(screen.getByTestId('mock-thread-column-runner-minted')).toBeDefined();
    });
  });
});
