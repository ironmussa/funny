import { afterEach, describe, expect, test } from 'bun:test';

import { GRID_COLS_KEY, GRID_ROWS_KEY } from '@/components/live-columns/grid-constants';
import {
  columnsOutOfScope,
  columnIdAllocator,
  createColumnIds,
  insertColumnId,
  isColumnEmpty,
  opensInNewColumn,
  removeColumnId,
  resizeColumnIds,
  withInsertedColumn,
  withoutColumn,
  withThreadInColumnAt,
  withThreadInFirstCell,
  withEmptiedColumnClosed,
  withThreadDroppedOnCell,
  withThreadInNewColumn,
} from '@/components/live-columns/grid-layout';
import {
  openThreadBesideInGrid,
  openThreadInGrid,
  removeThreadFromGrid,
  useGridColumnFocus,
  useGridThreadOpener,
} from '@/components/live-columns/grid-thread-opener';
import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import { GRID_CELLS_KEY } from '@/lib/grid-storage';

describe('grid-layout', () => {
  // A fork opens beside its source: in a new column right after the source's.
  test('withThreadInColumnAt inserts a column at the index with the thread on top', () => {
    // 3x1 grid: [t0, t1, t2] -> fork of t1 goes between t1 and t2
    const cells = { '0': 't0', '1': 't1', '2': 't2' };
    expect(withThreadInColumnAt(cells, 'fork', 2, 3)).toEqual({
      '0': 't0',
      '1': 't1',
      '2': 'fork',
      '3': 't2',
    });
  });

  test('openThreadBesideInGrid is false without a mounted grid, and delegates with one', () => {
    useGridThreadOpener.getState().setOpenBeside(null);
    expect(openThreadBesideInGrid('fork', 'src')).toBe(false);
    const calls: [string, string][] = [];
    useGridThreadOpener.getState().setOpenBeside((id, beside) => calls.push([id, beside]));
    expect(openThreadBesideInGrid('fork', 'src')).toBe(true);
    expect(calls).toEqual([['fork', 'src']]);
    useGridThreadOpener.getState().setOpenBeside(null);
  });

  test('withThreadInNewColumn appends a column with the thread in its top cell', () => {
    // 2x2 grid: row 0: [t0, t1], row 1: [t2, -] -> 3 columns
    const cells = { '0': 't0', '1': 't1', '2': 't2' };
    expect(withThreadInNewColumn(cells, 'new', 2)).toEqual({
      '0': 't0',
      '1': 't1',
      '2': 'new',
      '3': 't2',
    });
  });

  test('isColumnEmpty is true only when no row of the column holds a thread', () => {
    // 2x2 grid: row 0: [t0, -], row 1: [-, t3]
    const cells = { '0': 't0', '3': 't3' };
    expect(isColumnEmpty(cells, 0, 2, 2)).toBe(false);
    expect(isColumnEmpty(cells, 1, 2, 2)).toBe(false);
    expect(isColumnEmpty({ '0': 't0' }, 1, 2, 2)).toBe(true);
  });

  test('withoutColumn drops a column and shifts columns to its right left', () => {
    // 3x2 grid:
    // row 0: [t0, t1, t2] -> indices 0, 1, 2
    // row 1: [t3, t4, t5] -> indices 3, 4, 5
    const assignments = {
      '0': 't0',
      '1': 't1',
      '2': 't2',
      '3': 't3',
      '4': 't4',
      '5': 't5',
    };

    expect(withoutColumn(assignments, 0, 3)).toEqual({
      '0': 't1',
      '1': 't2',
      '2': 't4',
      '3': 't5',
    });

    expect(withoutColumn(assignments, 1, 3)).toEqual({
      '0': 't0',
      '1': 't2',
      '2': 't3',
      '3': 't5',
    });
  });

  test('withInsertedColumn shifts columns at or right of insertIndex right', () => {
    // 2x2 grid:
    // row 0: [t0, t1] -> indices 0, 1
    // row 1: [t2, t3] -> indices 2, 3
    const assignments = {
      '0': 't0',
      '1': 't1',
      '2': 't2',
      '3': 't3',
    };

    // Insert at 0 -> 3x2 grid: [_, t0, t1] / [_, t2, t3]
    expect(withInsertedColumn(assignments, 0, 2)).toEqual({
      '1': 't0',
      '2': 't1',
      '4': 't2',
      '5': 't3',
    });

    // Append at 2 -> 3x2 grid: [t0, t1, _] / [t2, t3, _]
    expect(withInsertedColumn(assignments, 2, 2)).toEqual({
      '0': 't0',
      '1': 't1',
      '3': 't2',
      '4': 't3',
    });
  });

  test('column ID helpers preserve surviving IDs on remove, insert, and resize', () => {
    let seq = 0;
    const nextId = () => `col-${seq++}`;

    const initial = createColumnIds(3, nextId);
    expect(initial).toEqual(['col-0', 'col-1', 'col-2']);

    // Removing the first column keeps col-1 and col-2 intact
    const afterRemove = removeColumnId(initial, 0);
    expect(afterRemove).toEqual(['col-1', 'col-2']);

    // Inserting at index 0 preserves col-1 and col-2
    const afterInsert = insertColumnId(afterRemove, 0, nextId());
    expect(afterInsert).toEqual(['col-3', 'col-1', 'col-2']);

    // Growing preserves existing IDs and appends fresh ones
    expect(resizeColumnIds(afterInsert, 4, nextId)).toEqual(['col-3', 'col-1', 'col-2', 'col-4']);

    // Shrinking preserves the prefix IDs
    expect(resizeColumnIds(afterInsert, 2, nextId)).toEqual(['col-3', 'col-1']);
  });

  test('opensInNewColumn only for a thread not shown, in a grid of several columns with threads', () => {
    expect(opensInNewColumn({ '0': 't0', '1': 't1' }, 'new', 2, 1)).toBe(true);
    expect(opensInNewColumn({ '0': 't0', '1': 't1' }, 't1', 2, 1)).toBe(false);
    expect(opensInNewColumn({ '0': 't0' }, 'new', 1, 1)).toBe(false);
    expect(opensInNewColumn({}, 'new', 3, 1)).toBe(false);
    // Cells 2 and 3 are hidden by the 2x1 layout.
    expect(opensInNewColumn({ '0': 't0', '3': 't3' }, 't3', 2, 1)).toBe(true);
  });

  test('withThreadInColumnAt takes the thread out of a cell the layout hides', () => {
    expect(withThreadInColumnAt({ '0': 't0', '1': 't1', '3': 't3' }, 't3', 2, 2)).toEqual({
      '0': 't0',
      '1': 't1',
      '2': 't3',
    });
  });

  test('withThreadInFirstCell replaces the first cell with a thread not in the grid', () => {
    expect(withThreadInFirstCell({ '0': 't0', '1': 't1' }, 'new', 2)).toEqual({
      '0': 'new',
      '1': 't1',
    });
    expect(withThreadInFirstCell({}, 'new', 1)).toEqual({ '0': 'new' });
  });

  test('withThreadInFirstCell leaves a thread already in the grid where it is', () => {
    const assignments = { '0': 't0', '3': 't3' };
    expect(withThreadInFirstCell(assignments, 't3', 4)).toBe(assignments);
  });

  test('withThreadInFirstCell moves a thread out of a cell the layout hides', () => {
    // A 3x1 grid set to 1x1 keeps cells 1 and 2: clicking t2 must show it.
    const assignments = { '0': 't0', '1': 't1', '2': 't2' };
    expect(withThreadInFirstCell(assignments, 't2', 1)).toEqual({ '0': 't2', '1': 't1' });
  });
});

describe('openThreadInGrid', () => {
  afterEach(() => useGridThreadOpener.setState({ open: null }));

  test('is false while the grid is not shown, so the caller navigates', () => {
    expect(openThreadInGrid('t1')).toBe(false);
  });

  test('hands the thread to the grid while it is shown', () => {
    const opened: string[] = [];
    useGridThreadOpener.getState().setOpen((id) => opened.push(id));
    expect(openThreadInGrid('t1')).toBe(true);
    expect(opened).toEqual(['t1']);
  });
});

describe('useGridColumnFocus', () => {
  afterEach(() => useGridColumnFocus.setState({ request: null }));

  test('asking the same thread again makes a new request, so the column flashes again', () => {
    const { requestFocus } = useGridColumnFocus.getState();
    requestFocus('t1');
    const first = useGridColumnFocus.getState().request;
    requestFocus('t1');
    const second = useGridColumnFocus.getState().request;
    expect(first?.threadId).toBe('t1');
    expect(second?.threadId).toBe('t1');
    expect(second?.nonce).not.toBe(first?.nonce);
  });

  test('consuming an older request leaves a newer one in place', () => {
    const { requestFocus, consume } = useGridColumnFocus.getState();
    requestFocus('t1');
    const older = useGridColumnFocus.getState().request!.nonce;
    requestFocus('t2');
    consume(older);
    expect(useGridColumnFocus.getState().request?.threadId).toBe('t2');
    consume(useGridColumnFocus.getState().request!.nonce);
    expect(useGridColumnFocus.getState().request).toBeNull();
  });
});

describe('columnsOutOfScope', () => {
  // 3 columns x 2 rows: col 0 = project a, col 1 = b + a, col 2 = pending b.
  const cells = { '0': 't-a', '1': 't-b', '4': 't-a2' };
  const pending = { 2: 'b' };
  const projectOf = (id: string) => ({ 't-a': 'a', 't-a2': 'a', 't-b': 'b', 't-s': '' })[id];

  test('hides nothing when every project is in scope', () => {
    expect(columnsOutOfScope(cells, pending, 3, 2, projectOf, []).size).toBe(0);
  });

  test('hides the columns whose threads are all in other projects', () => {
    expect([...columnsOutOfScope(cells, pending, 3, 2, projectOf, ['a'])]).toEqual([2]);
    expect([...columnsOutOfScope(cells, pending, 3, 2, projectOf, ['b'])]).toEqual([0]);
  });

  test('keeps empty, scratch and unknown-project columns', () => {
    const other = { '0': 't-s', '1': 't-unknown' };
    expect(columnsOutOfScope(other, {}, 3, 2, projectOf, ['a']).size).toBe(0);
  });

  // Regression: a quick chat picked into a column while projects were picked
  // composed in a hidden column, so picking it seemed to do nothing.
  test('keeps a column composing a quick chat', () => {
    expect(columnsOutOfScope({}, { 0: SCRATCH_PICK }, 1, 1, projectOf, ['a']).size).toBe(0);
  });
});

// Regression: a thread taken out of the grid while another view is shown kept
// its column in the saved count, so the grid reopened with an empty column per
// removed thread.
describe('removeThreadFromGrid with the grid not mounted', () => {
  afterEach(() => {
    useGridThreadOpener.setState({ remove: null });
    localStorage.clear();
  });

  test('closes the saved column the thread leaves empty', () => {
    localStorage.setItem(GRID_COLS_KEY, '3');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't0', '1': 't1', '2': 't2' }));
    removeThreadFromGrid('t1');
    expect(localStorage.getItem(GRID_COLS_KEY)).toBe('2');
    expect(JSON.parse(localStorage.getItem(GRID_CELLS_KEY)!)).toEqual({ '0': 't0', '1': 't2' });
  });

  test('keeps a column that still holds another thread', () => {
    localStorage.setItem(GRID_COLS_KEY, '2');
    localStorage.setItem(GRID_ROWS_KEY, '2');
    // Column 1 holds t1 (row 0) and t3 (row 1).
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't0', '1': 't1', '3': 't3' }));
    removeThreadFromGrid('t1');
    expect(localStorage.getItem(GRID_COLS_KEY)).toBe('2');
    expect(JSON.parse(localStorage.getItem(GRID_CELLS_KEY)!)).toEqual({ '0': 't0', '3': 't3' });
  });

  test('keeps the only column', () => {
    localStorage.setItem(GRID_COLS_KEY, '1');
    localStorage.setItem(GRID_ROWS_KEY, '1');
    localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't0' }));
    removeThreadFromGrid('t0');
    expect(localStorage.getItem(GRID_COLS_KEY)).toBe('1');
    expect(JSON.parse(localStorage.getItem(GRID_CELLS_KEY)!)).toEqual({});
  });
});

describe('withEmptiedColumnClosed', () => {
  test('closes an empty column and shifts the rest left', () => {
    expect(withEmptiedColumnClosed({ '0': 'a', '2': 'c' }, {}, 1, 3, 1)).toEqual({
      cells: { '0': 'a', '1': 'c' },
      pending: {},
      cols: 2,
      removed: 1,
    });
  });

  test('keeps a column composing a new thread', () => {
    const closed = withEmptiedColumnClosed({ '0': 'a' }, { '1': 'p1' }, 1, 2, 1);
    expect(closed.removed).toBeNull();
    expect(closed.cols).toBe(2);
  });
});

// Regression: dragging a thread out of its column left that column empty.
describe('withThreadDroppedOnCell', () => {
  test('reports the column the thread left', () => {
    expect(withThreadDroppedOnCell({ '0': 'a', '2': 'c' }, 'c', 1, 3)).toEqual({
      cells: { '0': 'a', '1': 'c' },
      sourceCol: 2,
    });
  });

  test('swaps with the thread in the target cell', () => {
    expect(withThreadDroppedOnCell({ '0': 'a', '1': 'b' }, 'a', 1, 2).cells).toEqual({
      '0': 'b',
      '1': 'a',
    });
  });

  test('a thread from outside the grid has no source column', () => {
    expect(withThreadDroppedOnCell({}, 'x', 0, 2).sourceCol).toBeNull();
  });
});

// Regression: a hot update runs the grid's module again while its columns keep
// their ids; the count started over and two columns got the same React key.
test('two column id allocators never give the same id', () => {
  const before = createColumnIds(3, columnIdAllocator());
  const after = resizeColumnIds(before, 6, columnIdAllocator());
  expect(new Set(after).size).toBe(6);
});
