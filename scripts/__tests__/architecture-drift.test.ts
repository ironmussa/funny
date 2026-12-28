import { describe, expect, test } from 'bun:test';

import {
  checkFindings,
  cycleFindings,
  cyclesIn,
  type Import,
  importsIn,
  shortestLoop,
} from '../architecture-drift';

test('what a file imports, and whether it is only a type', () => {
  const text = `import type { A } from './a';
import { type B, c } from './b';
import './c';
export * from './d';
export type { E } from './e';
const lazy = () => import('./f');
const text = "nothing from './g'";
`;
  expect(importsIn(text)).toEqual([
    { to: './a', isType: true },
    { to: './b', isType: false },
    { to: './c', isType: false },
    { to: './d', isType: false },
    { to: './e', isType: true },
    { to: './f', isType: false },
  ]);
});

describe('circles', () => {
  const to = (...names: string[]): Import[] => names.map((name) => ({ to: name, isType: false }));
  const graph = new Map([
    ['a', to('b')],
    ['b', to('c', 'd')],
    ['c', [{ to: 'a', isType: true }]],
    ['d', to('e')],
    ['e', to('d')],
    ['f', to('a', 'not-a-file')],
  ]);

  test('the groups of files that reach each other, the largest first', () => {
    expect(cyclesIn(graph, 2)).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e'],
    ]);
    expect(cyclesIn(graph, 3)).toEqual([['a', 'b', 'c']]);
  });

  test('the shortest way around marks the step of a type', () => {
    expect(shortestLoop(graph, 'a')).toEqual(['a', 'b', 'c', 'a (type)']);
    expect(shortestLoop(graph, 'f')).toEqual([]);
  });

  test('a finding is named by the first file', () => {
    expect(cycleFindings('import', graph, 3).map((line) => JSON.parse(line))).toEqual([
      {
        ...{ id: 'import-cycle:a', size: 3 },
        shortestLoop: ['a', 'b', 'c', 'a (type)'],
        members: ['a', 'b', 'c'],
      },
    ]);
  });
});

test('a check nothing runs, directly or through another script', () => {
  const scripts = {
    lint: 'bun run fitness:one && bun lint',
    'fitness:one': 'bun scripts/fitness/check-one.ts',
    'fitness:two': 'bun scripts/fitness/check-two.ts',
  };
  const checks = ['one', 'two', 'three', 'four'].map((name) => `scripts/fitness/check-${name}.ts`);
  const hooks = 'run: bun run lint\nrun: bun scripts/fitness/check-three.ts';
  expect(checkFindings(checks, scripts, hooks)).toEqual([
    '{"id":"check-not-run:scripts/fitness/check-two.ts","script":"fitness:two"}',
    '{"id":"check-not-run:scripts/fitness/check-four.ts","script":null}',
  ]);
  const off = '  # bun run lint\n# bun scripts/fitness/check-three.ts';
  expect(checkFindings(checks, scripts, off)).toHaveLength(4);
});
