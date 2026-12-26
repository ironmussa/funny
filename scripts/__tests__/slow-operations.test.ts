import { expect, test } from 'bun:test';

import { blockFindings, operationFindings, type Block, type SpanStats } from '../slow-operations';

const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 20, 12);

const span = (name: string, more: Partial<SpanStats> = {}): SpanStats => ({
  ...{ channel: 'funny-runtime', name, runs: 100, slow: 50, days: 3 },
  ...{ mean_ms: 900.4, worst_ms: 4000.2, last: START },
  ...more,
});
const idsOf = (lines: string[]) => lines.map((line) => JSON.parse(line).id);

test('a slow operation is one that is slow often, in part of its runs and on several days', () => {
  const lines = operationFindings(
    [
      span('git.diff', { slow: '20' }),
      span('few', { slow: 19 }),
      span('rare', { runs: 1000, slow: 49 }),
      span('one bad day', { days: 2 }),
    ],
    [],
  );
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    {
      id: 'slow-operation:funny-runtime:git.diff',
      ...{ runs: 100, overOneSecond: 20, meanMs: 900, worstMs: 4000, last: '2026-12-20' },
      makesWait: [],
    },
  ]);
});

test('a request that only waits for a slow operation is named by it, not a finding of its own', () => {
  const child = { channel: 'funny-runtime', parent: 'GET /status', child: 'git.diff' };
  const spans = [span('GET /status'), span('git.diff', { slow: 60 })];
  const lines = operationFindings(spans, [{ ...child, slow: '35' }]);
  expect(idsOf(lines)).toEqual(['slow-operation:funny-runtime:git.diff']);
  expect(JSON.parse(lines[0] ?? '').makesWait).toEqual(['GET /status']);
  expect(operationFindings(spans, [{ ...child, slow: 34 }])).toHaveLength(2);
});

const blocks = (block: Partial<Block>, times = 6): Block[] =>
  Array.from({ length: times }, (_, at) => ({
    ...{ channel: 'funny-client', time: START + (at % 3) * DAY_MS, ms: 600 },
    ...block,
  }));

test('a frame of the development client counts from a second on, a compiled one before', () => {
  const click = { view: '"threads"', invoker: '"BUTTON#radix-1.onclick"' };
  const compiled = { ...click, src: '"index-B1x_9aZq.js"' };
  const development = { ...click, src: '"ThreadView.tsx"' };
  expect(blockFindings(blocks(development), [])).toEqual([]);
  const [line = ''] = blockFindings(
    [...blocks(compiled), ...blocks({ ...development, ms: 1500, target: 'thread-w8AQAZvyuTX' })],
    [],
  );
  expect(JSON.parse(line)).toEqual({
    id: 'frozen-screen:threads:BUTTON.onclick',
    ...{ times: 12, worstMs: 1500, last: '2026-12-22', inCompiledClient: 6 },
    ...{ targets: ['thread-<id>'], sources: ['ThreadView.tsx'] },
  });
});

test('a process that froze names what ran, and a suspended computer is not a freeze', () => {
  const server = { channel: 'funny-server' };
  const during = [
    { ...server, name: 'GET /a', blocks: 1 },
    { ...server, name: 'GET /b', blocks: '4' },
    { channel: 'funny-runtime', name: 'git.scan', blocks: 9 },
  ];
  const [line = ''] = blockFindings(blocks(server), during);
  expect(JSON.parse(line)).toEqual({
    id: 'frozen-process:funny-server',
    ...{ times: 6, worstMs: 600, last: '2026-12-22', during: ['GET /b (4)', 'GET /a (1)'] },
  });
  expect(blockFindings(blocks({ ...server, ms: 40_000 }), during)).toEqual([]);
  expect(blockFindings(blocks(server, 4), during)).toEqual([]);
});
