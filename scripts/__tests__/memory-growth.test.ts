import { expect, test } from 'bun:test';

import { growthFinding, growthOf, judgedProcesses, type QuarterLow } from '../memory-growth';

const MB = 1_048_576;
/** A process whose lowest memory of each quarter of an hour is `mb`. */
const process = (name: string, mb: number[]): QuarterLow[] =>
  mb.map((value, at) => ({ process: `"${name}"`, quarter: String(at), bytes: value * MB }));
const rising = [100, 101, 102, 103, 150, 151, 152, 153, 200, 201, 202, 203];

test('growth is a floor that rises in each third, not a peak nor a cache that filled', () => {
  expect(growthOf(process('a', rising))).toEqual({
    ...{ hours: 3, fromMb: 100, toMb: 200, last: '1970-01-01' },
  });
  expect(growthOf(process('a', rising).reverse())?.toMb).toBe(200);
  // It came back down, it filled and stopped, it grew too little.
  expect(growthOf(process('a', [...rising.slice(0, 11), 100]))).toBeNull();
  expect(growthOf(process('a', [100, 100, 100, 100, ...Array(8).fill(200)]))).toBeNull();
  expect(
    growthOf(
      process(
        'a',
        rising.map((mb) => mb / 4),
      ),
    ),
  ).toBeNull();
});

test('a finding needs two processes that grew, and says how many were judged', () => {
  const lows = [
    ...process('a', rising),
    ...process(
      'b',
      rising.map((mb) => mb * 2),
    ),
    ...process('flat', Array(12).fill(100)),
    ...process('short', rising.slice(0, 11)),
  ];
  const judged = judgedProcesses(lows);
  expect(judged).toHaveLength(3);
  expect(growthFinding(judgedProcesses(lows.slice(0, 12)), [])).toBeNull();
  const types = [
    { type: '"Array"', first: 10, last: 5 },
    { type: '"Map"', first: '10', last: '50' },
  ];
  expect(JSON.parse(growthFinding(judged, types) ?? '')).toMatchObject({
    id: 'memory-growth:funny-runtime',
    ...{ grew: 2, judged: 3 },
    processes: [
      { fromMb: 200, toMb: 400 },
      { fromMb: 100, toMb: 200 },
    ],
    objectsAdded: [{ type: 'Map', added: 40 }],
  });
});
