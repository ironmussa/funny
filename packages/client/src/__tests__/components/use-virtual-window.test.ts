import { describe, expect, test } from 'bun:test';

import {
  mountedRowIndexes,
  prependShift,
  ROWS_MOUNTED_WITHOUT_VIEWPORT,
} from '@/components/thread/use-virtual-window';

/** Sections of ten rows: a row's header is the start of its ten. */
const sectionStartOf = (index: number) => index - (index % 10);

describe('mountedRowIndexes', () => {
  test('mounts the window the virtualizer computed', () => {
    expect(
      mountedRowIndexes({
        windowIndexes: [20, 21, 22, 23],
        visibleStartIndex: 21,
        carry: null,
        count: 500,
        sectionStartOf,
      }),
    ).toEqual([20, 21, 22, 23]);
  });

  test('mounts the header of the section in view, however far above the window', () => {
    expect(
      mountedRowIndexes({
        windowIndexes: [36, 37, 38, 39, 40, 41],
        visibleStartIndex: 38,
        carry: null,
        count: 500,
        sectionStartOf,
      }),
    ).toEqual([30, 36, 37, 38, 39, 40, 41]);
  });

  test('without a viewport size it mounts the rows a thread opens on, not all of them', () => {
    const indexes = mountedRowIndexes({
      windowIndexes: [],
      visibleStartIndex: null,
      carry: null,
      count: 3000,
      // Each row its own section: a header above the last rows would be mounted too.
      sectionStartOf: (index) => index,
    });
    expect(indexes.length).toBe(ROWS_MOUNTED_WITHOUT_VIEWPORT);
    expect(indexes.at(-1)).toBe(2999);
    expect(indexes[0]).toBe(3000 - ROWS_MOUNTED_WITHOUT_VIEWPORT);
  });

  test('a thread shorter than that is mounted whole', () => {
    expect(
      mountedRowIndexes({
        windowIndexes: [],
        visibleStartIndex: null,
        carry: null,
        count: 3,
        sectionStartOf,
      }),
    ).toEqual([0, 1, 2]);
  });

  test('after a prepend the rows on screen stay mounted, not the top of the new page', () => {
    // The virtualizer still holds the old offset: its window is the new rows.
    const indexes = mountedRowIndexes({
      windowIndexes: [0, 1, 2, 3, 4, 5],
      visibleStartIndex: 0,
      carry: { startIndex: 198, endIndex: 206, shift: 180 },
      count: 400,
      sectionStartOf,
    });
    expect(indexes).toEqual([190, 198, 199, 200, 201, 202, 203, 204, 205, 206]);
  });

  test('after a prepend none of the new rows is mounted, a section header included', () => {
    // The scroll moves by the height the list holds for the new rows: a new
    // row mounted at its real height would make that height wrong.
    const indexes = mountedRowIndexes({
      windowIndexes: [0, 1, 2],
      visibleStartIndex: 0,
      carry: { startIndex: 175, endIndex: 190, shift: 185 },
      count: 400,
      sectionStartOf,
    });
    expect(indexes).toEqual([185, 186, 187, 188, 189, 190]);
  });

  test('a carry is clamped to the rows that exist', () => {
    expect(
      mountedRowIndexes({
        windowIndexes: [],
        visibleStartIndex: null,
        carry: { startIndex: -5, endIndex: 12, shift: 0 },
        count: 4,
        sectionStartOf,
      }),
    ).toEqual([0, 1, 2, 3]);
  });

  test('an empty thread mounts nothing', () => {
    expect(
      mountedRowIndexes({
        windowIndexes: [],
        visibleStartIndex: null,
        carry: null,
        count: 0,
        sectionStartOf,
      }),
    ).toEqual([]);
  });
});

describe('prependShift', () => {
  const indexByKey = new Map([
    ['new-a', 0],
    ['new-b', 1],
    ['old-first', 2],
  ]);

  test('is the index the previous first row has now', () => {
    expect(prependShift('old-first', indexByKey)).toBe(2);
  });

  test('is 0 when the first row did not move, is gone, or there was none', () => {
    expect(prependShift('new-a', indexByKey)).toBe(0);
    expect(prependShift('reloaded-away', indexByKey)).toBe(0);
    expect(prependShift(undefined, indexByKey)).toBe(0);
  });
});
