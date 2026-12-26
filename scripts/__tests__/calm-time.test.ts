import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';

import { calmOutside, mergedIntervals } from '../lib/calm-time';

test('runs that touch, or almost, are one', () => {
  const runs = [
    { start: 100_000, end: 200_000 },
    { start: 0, end: 50_000 },
    { start: 60_000, end: 90_000 },
    { start: 300_000, end: 310_000 },
  ];
  expect(mergedIntervals(runs)).toEqual([
    { start: 0, end: 200_000 },
    { start: 300_000, end: 310_000 },
  ]);
});

test('the condition leaves out what happened in a run, and nothing when there was none', () => {
  const db = new Database(':memory:');
  const calm = (...args: Parameters<typeof calmOutside>) => {
    const { table, during } = calmOutside(...args);
    const moments = 'moments(at) AS (VALUES (5), (15), (25))';
    return db
      .query<{ at: number }, []>(
        `WITH ${table}, ${moments} SELECT at FROM moments WHERE ${during('at')}`,
      )
      .all()
      .map(({ at }) => at);
  };
  expect(calm([{ start: 10, end: 20 }])).toEqual([5, 25]);
  expect(calm([])).toEqual([5, 15, 25]);
});
