import { expect, test } from 'bun:test';

import { gapFindings, noisyFindings } from '../telemetry-gaps';

const memory = ['funny-server', 'funny-runtime', 'funny-client'].map((channel) => ({
  ...{ channel, name: 'memory.rss', unit: '1' },
}));

test('a noisy message is a large part of the log of its process, without what is private', () => {
  const line = { channel: 'funny-server', level: 30, namespace: 'git', times: 600 };
  const lines = noisyFindings(
    [
      {
        ...line,
        start: 'Read /home/someone/x',
        example: 'Read /home/someone/x for ana@example.com',
      },
      { ...line, start: 'few', example: 'few', times: 499 },
      { ...line, channel: 'funny-runtime', start: 'small part', example: 'small part' },
    ],
    new Map([
      ['funny-server', 6000],
      ['funny-runtime', 100_000],
    ]),
  );
  expect(lines.map((text) => JSON.parse(text))).toEqual([
    {
      id: 'noisy-log:funny-server:Read <path>',
      ...{ times: 600, percent: 10, level: 'info', namespace: 'git' },
      example: 'Read <path> for <email>',
    },
  ]);
});

test('what a process does not record, one finding for each kind', () => {
  const ids = (...args: Parameters<typeof gapFindings>) =>
    gapFindings(...args).map((line) => JSON.parse(line).id);
  expect(ids([], memory)).toEqual([]);
  expect(ids([], memory.slice(1))).toEqual(['no-memory-metric:funny-server']);

  const errors = { channel: 'funny-server', namespace: 'auth', errors: '20' };
  expect(ids([{ ...errors, traced: 10 }], memory)).toEqual([]);
  expect(ids([{ ...errors, traced: '9' }], memory)).toEqual(['errors-without-trace:funny-server']);

  const metric = { channel: 'funny-client', name: 'frames.dropped' };
  expect(ids([], [...memory, { ...metric, unit: '' }])).toEqual([
    'metrics-without-unit:funny-client',
  ]);
  const inBytes = [
    { ...metric, unit: 'By' },
    { ...metric, name: 'frames.bytes', unit: 'By' },
  ];
  expect(gapFindings([], [...memory, ...inBytes]).map((line) => JSON.parse(line))).toEqual([
    { id: 'wrong-unit:funny-client', count: 1, metrics: ['frames.dropped'] },
  ]);
});
