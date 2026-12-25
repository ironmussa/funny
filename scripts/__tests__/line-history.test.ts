import { expect, test } from 'bun:test';

import { blamedDays } from '../lib/line-history';

test('each line has the day of its commit, repeated commits included', () => {
  const commit = 'a'.repeat(40);
  const entry = (from: number, to: number, time: number) =>
    [
      `${commit} ${from} ${to} 1`,
      'author A',
      `author-time ${time}`,
      'filename a.ts',
      '\tcode',
    ].join('\n');
  const porcelain = `${entry(3, 7, 1_790_000_000)}\n${entry(9, 12, 1_760_000_000)}\n`;
  expect([...blamedDays(porcelain)]).toEqual([
    [7, '2026-09-21'],
    [12, '2025-10-09'],
  ]);
});
