import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { createRepoGithub, mergeStates } from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

const pull = (state: string, head: string, autoMerge = false) => ({
  state,
  headRefOid: head,
  baseRefName: 'main',
  autoMergeRequest: autoMerge ? { enabledAt: '2026-12-16T00:00:00Z' } : null,
});

function github(answer: (query: string) => unknown) {
  const queries: Array<{ query: string; variables: unknown }> = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    expect(url).toBe('https://api.github.com/graphql');
    const body = JSON.parse(String(init?.body));
    queries.push(body);
    return new Response(JSON.stringify(answer(body.query)), { status: 200 });
  });
  return { gh: createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }), queries };
}

describe('mergeStates', () => {
  test('reads many pull requests in one request', async () => {
    const { gh, queries } = github(() => ({
      data: {
        repository: {
          pr9: pull('MERGED', 'a'),
          pr12: pull('OPEN', 'b', true),
          pr13: pull('CLOSED', 'c'),
          pr99: null,
        },
      },
      errors: [
        { type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest with the number of 99.' },
      ],
    }));

    const states = (await mergeStates(gh, 'o/r', [9, 12, 13, 99, 12]))._unsafeUnwrap();

    expect(queries).toHaveLength(1);
    expect(queries[0]!.variables).toEqual({ owner: 'o', name: 'r' });
    expect(states).toEqual(
      new Map([
        [9, { state: 'merged', headSha: 'a', baseRef: 'main', autoMerge: false }],
        [12, { state: 'open', headSha: 'b', baseRef: 'main', autoMerge: true }],
        [13, { state: 'closed', headSha: 'c', baseRef: 'main', autoMerge: false }],
      ]),
    );
  });

  test('asks in chunks of 50', async () => {
    const { gh, queries } = github((query) => ({
      data: {
        repository: Object.fromEntries(
          [...query.matchAll(/pr(\d+):/g)].map((m) => [`pr${m[1]}`, pull('OPEN', m[1]!)]),
        ),
      },
    }));
    const numbers = Array.from({ length: 120 }, (_, i) => i + 1);

    const states = (await mergeStates(gh, 'o/r', numbers))._unsafeUnwrap();

    expect(queries).toHaveLength(3);
    expect(states.size).toBe(120);
  });

  test('no pull requests asks nothing', async () => {
    const { gh, queries } = github(() => ({}));
    expect((await mergeStates(gh, 'o/r', []))._unsafeUnwrap().size).toBe(0);
    expect(queries).toHaveLength(0);
  });

  test('an answer without the repository fails the read', async () => {
    const { gh } = github(() => ({ data: { repository: null }, errors: [{ message: 'nope' }] }));
    const error = (await mergeStates(gh, 'o/r', [1]))._unsafeUnwrapErr();
    expect(error.message).toContain('nope');
  });
});
