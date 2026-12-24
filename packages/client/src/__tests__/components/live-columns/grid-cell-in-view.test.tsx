import { afterEach, describe, expect, test } from 'bun:test';

import {
  GRID_CELL_THREAD_ATTR,
  GRID_SCROLLER_ATTR,
  gridCellInView,
} from '@/components/live-columns/grid-cell-in-view';

function box(el: Element, left: number, right: number) {
  el.getBoundingClientRect = () => new DOMRect(left, 0, right - left, 100);
}

function addCell(threadId: string, left: number, right: number) {
  const scroller = document.createElement('div');
  scroller.setAttribute(GRID_SCROLLER_ATTR, '');
  box(scroller, 100, 1000);
  const cell = document.createElement('div');
  cell.setAttribute(GRID_CELL_THREAD_ATTR, threadId);
  box(cell, left, right);
  scroller.append(cell);
  document.body.append(scroller);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('gridCellInView', () => {
  test('a cell that shows at least in part is in view', () => {
    addCell('t1', 900, 1550);
    expect(gridCellInView('t1')).toBe(true);
  });

  test('a cell scrolled past either edge is not', () => {
    addCell('right', 1000, 1650);
    addCell('left', -550, 100);
    expect(gridCellInView('right')).toBe(false);
    expect(gridCellInView('left')).toBe(false);
  });

  test('a thread with no cell is not', () => {
    expect(gridCellInView('none')).toBe(false);
  });
});
