import { describe, expect, test } from 'bun:test';

import { publicText } from '../lib/public-text';
import { errorFindings, type LoggedError } from '../production-errors';

const logged = (
  msg: string,
  data: Record<string, string | number> = {},
  more: Partial<LoggedError> = {},
): LoggedError => ({
  channel: 'funny-server',
  msg,
  data: JSON.stringify(data),
  times: 3,
  last: Date.UTC(2026, 11, 20, 23, 59),
  ...more,
});
const ids = (...rows: LoggedError[]) => errorFindings(rows).map((line) => JSON.parse(line).id);

describe('the errors of a week', () => {
  test('one error with other ids, times and paths is one finding', () => {
    const at = (id: string, ms: number) =>
      logged(
        'Failed to create thread',
        { error: `Tunnel to runner ${id} timed out after ${ms}ms in /home/someone/x` },
        { times: 1 },
      );
    const rows = [
      at('w8AQAZvyuTXznDLs3sDG5', 1),
      at('DYgOrmlsYwFrvIvrHcePT', 30_000),
      at('047ac2d3-ae7b-4a13-824e-b3a1fdb7ed28', 12),
    ];
    expect(ids(...rows)).toEqual([
      'funny-server | Failed to create thread | Tunnel to runner <id> timed out after <n>ms in <path>',
    ]);
    expect(ids(...rows.slice(1))).toEqual([]);
  });

  test('says how many times in all and the day of the last one, whatever the order', () => {
    const at = (times: string, last: string) => logged('boom', {}, { times, last });
    const rows = [at('2', String(Date.UTC(2026, 11, 22))), at('4', String(Date.UTC(2026, 11, 21)))];
    expect(errorFindings(rows).map((line) => JSON.parse(line))).toEqual([
      { id: 'funny-server | boom', times: 6, last: '2026-12-22', source: [] },
    ]);
  });

  test('another cause, or another request, is another finding', () => {
    const request = (path: string) =>
      logged('API request failed', { method: 'GET', path, status: 500, error: 'HTTP 500' });
    expect(ids(request('/a/w8AQAZvyuTXznDLs3sDG5?x=1'), request('/b'))).toEqual([
      'funny-server | API request failed | GET /a/<id> 500 | HTTP 500',
      'funny-server | API request failed | GET /b 500 | HTTP 500',
    ]);
  });

  test('a server error that is not the runner being away is a finding', () => {
    const status = (code: number) => logged('failed', { path: '/a', status: code });
    expect(ids(...[404, 500, 501, 502, 504, 505].map(status))).toEqual([
      'funny-server | failed | /a 500',
      'funny-server | failed | /a 501',
      'funny-server | failed | /a 505',
    ]);
  });

  test('answers, restarts and half-saved files are left out', () => {
    expect(
      ids(
        logged('API request failed', { path: '/a', status: 404, error: 'Not found' }),
        logged('API request failed', { path: '/a', status: 502, error: 'HTTP 502' }),
        logged('stop failed', { error: 'TypeError: Failed to fetch' }),
        logged('[vite] Failed to reload /src/App.tsx.'),
      ),
    ).toEqual([]);
  });

  test("the browser's console: the error it carries, its files, and no template values", () => {
    const carried =
      '%o\n\n%s {"__type":"Error","name":"TypeError","message":"x is null","stack":"at f (https://localhost:5173/src/a/B.tsx?t=17:3:1)"}';
    const [first] = errorFindings([logged(carried)]).map((line) => JSON.parse(line));
    expect(first).toEqual({
      id: 'funny-server | TypeError: x is null',
      times: 3,
      last: '2026-12-20',
      source: ['packages/client/src/a/B.tsx'],
    });
    expect(
      ids(logged('Two children with the same key, `%s`. Keys are unique. secret-name')),
    ).toEqual(['funny-server | Two children with the same key, `%s`. Keys are unique.']);
  });

  test('data that is not JSON is read as none', () => {
    expect(ids(logged('boom', {}, { data: 'x' }), logged('bang', {}, { data: null }))).toEqual([
      'funny-server | bang',
      'funny-server | boom',
    ]);
  });
});

test('text for a public issue names no person, folder, address or token', () => {
  expect(
    publicText(
      'someone@example.com at https://host.example/p?q=1 in ~/work/app, key sk-fake-0123456789abcdef\nmore',
    ),
  ).toBe('<email> at <url> in <path>, key <id>');
  expect(publicText("ENOENT: open '/srv/customer/config.json'")).toBe("ENOENT: open '<path>'");
  expect(publicText('see packages/core/src/a.ts and/or b')).toBe(
    'see packages/core/src/a.ts and/or b',
  );
  expect(publicText('HTTP 500 after 20 tries')).toBe('HTTP 500 after <n> tries');
});
