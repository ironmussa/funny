import { expect, test } from 'bun:test';

import { childFindings, routeFindings, type RouteHour } from '../repeated-work';

test('an operation repeated under ten others or more, the one that takes longest first', () => {
  const row = { channel: 'funny-runtime', parent: 'GET /status', last: Date.UTC(2026, 11, 20) };
  const lines = childFindings([
    { ...row, child: 'git.scan', parents: 10, most: 14, total: 120, total_ms: 600 },
    {
      ...row,
      child: 'github.pr_lookup',
      parents: '20',
      most: '30',
      total: '400',
      total_ms: '8000',
    },
    { ...row, child: 'rare', parents: 9, most: 99, total: 891, total_ms: 99_000 },
  ]);
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    {
      id: 'repeated-child:funny-runtime:GET /status > github.pr_lookup',
      ...{ parents: 20, mostUnderOne: 30, meanUnderOne: 20, meanChildMs: 20, last: '2026-12-20' },
    },
    {
      id: 'repeated-child:funny-runtime:GET /status > git.scan',
      ...{ parents: 10, mostUnderOne: 14, meanUnderOne: 12, meanChildMs: 5, last: '2026-12-20' },
    },
  ]);
});

const hours = (requests: number[], more: Partial<RouteHour> = {}): RouteHour[] =>
  requests.map((count) => ({
    ...{ channel: 'funny-client', method: '"GET"', route: '"/device/status"' },
    ...{ requests: count, unchanged: 0 },
    ...more,
  }));

test('a request is busy when it is made all the time for several hours, not in one burst', () => {
  expect(routeFindings(hours([9000, 100, 100, 100, 100]))).toEqual([]);
  expect(
    routeFindings(hours([240, 240, 240, 240, 300, 10])).map((line) => JSON.parse(line)),
  ).toEqual([
    {
      id: 'busy-request:GET /device/status',
      ...{ requests: 1270, activeHours: 6, busyHours: 5, mostInAnHour: 300 },
    },
  ]);
});

test('GitHub is a finding only when its answers did not change', () => {
  const server = { channel: 'funny-server', route: '/repos/:repo' };
  const busy = [250, 250, 250, 250, 250];
  expect(routeFindings(hours(busy, { ...server, unchanged: 190 }))).toEqual([]);
  const [line = ''] = routeFindings(hours(busy, { ...server, unchanged: 245 }));
  expect(JSON.parse(line)).toMatchObject({
    id: 'github-polling:funny-server:GET /repos/:repo',
    unchangedPercent: 98,
  });
});

test('one route with other ids is one finding', () => {
  const lines = routeFindings([
    ...hours([300, 300, 300], { route: '/threads/w8AQAZvyuTXznDLs3sDG5' }),
    ...hours([300, 300, 300], { route: '/threads/DYgOrmlsYwFrvIvrHcePT' }),
  ]);
  expect(lines.map((line) => JSON.parse(line).id)).toEqual(['busy-request:GET /threads/<id>']);
});
