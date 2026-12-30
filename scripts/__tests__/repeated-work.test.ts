import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';

import { childFindings, routeFindings, routesSql, type RouteUse } from '../repeated-work';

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

const use = (requests: number[], more: Partial<RouteUse> = {}): RouteUse => ({
  ...{ channel: 'funny-client', method: '"GET"', route: '"/device/status"', unchanged: 0 },
  by_hour: requests.map((count, hour) => `${hour}:${count}`).join(','),
  ...more,
});

test('a request is busy when it is made all the time for several hours, not in one burst', () => {
  expect(routeFindings([use([9000, 100, 100, 100, 100])])).toEqual([]);
  expect(
    routeFindings([use([240, 240, 240, 240, 300, 10])]).map((line) => JSON.parse(line)),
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
  expect(routeFindings([use(busy, { ...server, unchanged: 950 })])).toEqual([]);
  const [line = ''] = routeFindings([use(busy, { ...server, unchanged: 1225 })]);
  expect(JSON.parse(line)).toMatchObject({
    id: 'github-polling:funny-server:GET /repos/:repo',
    unchangedPercent: 98,
  });
});

test('one route with other ids is one finding, and an hour they share is one hour', () => {
  const lines = routeFindings([
    use([150, 150, 150, 150, 150], { route: '/threads/w8AQAZvyuTXznDLs3sDG5' }),
    use([150, 150, 150, 150, 150], { route: '/threads/DYgOrmlsYwFrvIvrHcePT' }),
  ]);
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    {
      id: 'busy-request:GET /threads/<id>',
      ...{ requests: 1500, activeHours: 5, busyHours: 5, mostInAnHour: 300 },
    },
  ]);
});

test('the query answers one row per route, however many hours it was asked for', () => {
  const HOUR_MS = 3_600_000;
  const db = new Database(':memory:');
  db.run('CREATE TABLE metrics (channel, name, time_unix_nano INTEGER, value, attributes)');
  const insert = db.prepare('INSERT INTO metrics VALUES (?, ?, CAST(? AS INTEGER), ?, ?)');
  const add = (
    channel: string,
    name: string,
    hour: number,
    value: number,
    attributes: Record<string, string | number>,
  ) => insert.run(channel, name, `${hour * HOUR_MS}000000`, value, JSON.stringify(attributes));
  for (const hour of [9, 10, 10, 11]) {
    // The value of the client's metric is a duration: each one is one request.
    add('funny-client', 'http.client.duration', hour, 87, { method: 'GET', path: '/profile' });
    const answer = { method: 'GET', route: '/repos/:repo', status: hour === 11 ? 200 : 304 };
    add('funny-server', 'github.app_request', hour, 5, answer);
  }
  const rows = db.query<RouteUse, []>(routesSql(10 * HOUR_MS)).all();
  db.close();
  const byChannel = Object.fromEntries(
    rows.map((row) => [row.channel, [row.by_hour.split(',').toSorted(), row.unchanged]]),
  );
  expect(rows).toHaveLength(2);
  expect(byChannel).toEqual({
    'funny-client': [['10:2', '11:1'], 0],
    'funny-server': [['10:10', '11:5'], 10],
  });
});
