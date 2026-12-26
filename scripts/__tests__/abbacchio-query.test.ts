import { afterEach, expect, spyOn, test } from 'bun:test';

import { jsonText, queryAbbacchio } from '../lib/abbacchio-query';

const request = spyOn(globalThis, 'fetch');
afterEach(() => request.mockReset());

test('a cut or refused answer is an error, never a shorter list', async () => {
  request.mockResolvedValueOnce(Response.json({ rows: [{ n: 1 }] }));
  expect(await queryAbbacchio<{ n: number }>('SELECT 1 AS n')).toEqual([{ n: 1 }]);
  request.mockResolvedValueOnce(
    Response.json({ rows: Array.from({ length: 10_000 }, () => ({})) }),
  );
  expect(queryAbbacchio('SELECT 1')).rejects.toThrow('more than 10000 rows');
  request.mockResolvedValueOnce(new Response('bad', { status: 400 }));
  expect(queryAbbacchio('SELECT 1')).rejects.toThrow('400: bad');
});

test('the text of a JSON field reads the same from both storages', () => {
  expect(['"a"', 'a', null, 5].map(jsonText)).toEqual(['a', 'a', '', '5']);
});
