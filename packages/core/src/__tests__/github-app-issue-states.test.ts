import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { createRepoGithub } from '../github-app/index.js';
import { issueStates } from '../github-app/issue-states.js';
import { fakeFetch } from './helpers/test-helpers.js';

const raw = (number: number, over: Record<string, unknown> = {}) => ({
  kind: 'Issue',
  number,
  title: `Issue ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  state: 'OPEN',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  labels: { nodes: [{ name: 'bug' }] },
  body: `Text ${number}`,
  ...over,
});

/** GitHub's GraphQL endpoint, answering each asked number with `issue(number)`. */
function github(issue: (number: number) => unknown, respond?: () => Response) {
  let requests = 0;
  const fetchImpl = fakeFetch(async (url, init) => {
    expect(url).toBe('https://api.github.com/graphql');
    requests++;
    if (respond) return respond();
    const { query, variables } = JSON.parse(String(init?.body));
    expect(variables).toEqual({ owner: 'o', name: 'r' });
    const numbers = [...query.matchAll(/issueOrPullRequest\(number: (\d+)\)/g)].map((m) =>
      Number(m[1]),
    );
    return Response.json({
      data: { repository: Object.fromEntries(numbers.map((n) => [`issue${n}`, issue(n)])) },
    });
  });
  return {
    gh: createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }),
    requests: () => requests,
  };
}

describe('issueStates', () => {
  test('reads many issues in one request, with the fields the REST endpoint answers', async () => {
    const answers: Record<number, unknown> = {
      7: raw(7),
      8: raw(8, { state: 'CLOSED', labels: { nodes: [] } }),
      // A pull request has its number among the issues'; a merged one is closed.
      9: raw(9, { kind: 'PullRequest', state: 'MERGED', labels: null, body: undefined }),
    };
    const { gh, requests } = github((n) => answers[n]);

    const issues = (await issueStates(gh, 'o/r', [7, 8, 9, 7]))._unsafeUnwrap();

    expect(requests()).toBe(1);
    expect(issues.get(7)).toEqual({
      number: 7,
      title: 'Issue 7',
      url: 'https://github.com/o/r/issues/7',
      state: 'open',
      pullRequest: false,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
      labels: ['bug'],
      body: 'Text 7',
    });
    expect(issues.get(8)).toMatchObject({ state: 'closed', pullRequest: false, labels: [] });
    expect(issues.get(9)).toMatchObject({ state: 'closed', pullRequest: true, labels: [] });
  });

  test('a missing number is left out, the others are read', async () => {
    const { gh } = github((n) => (n === 8 ? null : raw(n)));
    const issues = (await issueStates(gh, 'o/r', [7, 8, 9]))._unsafeUnwrap();
    expect([...issues.keys()]).toEqual([7, 9]);
  });

  test('asks 50 at a time, and nothing for no issues', async () => {
    const { gh, requests } = github((n) => raw(n));
    expect((await issueStates(gh, 'o/r', []))._unsafeUnwrap().size).toBe(0);
    expect(requests()).toBe(0);
    const numbers = Array.from({ length: 120 }, (_, i) => i + 1);
    expect((await issueStates(gh, 'o/r', numbers))._unsafeUnwrap().size).toBe(120);
    expect(requests()).toBe(3);
  });

  test('an answer without the repository fails the read', async () => {
    const { gh } = github(
      () => null,
      () => Response.json({ data: { repository: null }, errors: [{ message: 'nope' }] }),
    );
    const error = (await issueStates(gh, 'o/r', [1]))._unsafeUnwrapErr();
    expect(error.message).toBe('GitHub could not read the issues of o/r: nope');
  });

  test('a rate-limited token is not asked again before its time, like any other read', async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    const { gh, requests } = github(
      () => null,
      () =>
        Response.json(
          { message: 'API rate limit exceeded' },
          {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset },
          },
        ),
    );
    expect((await issueStates(gh, 'o/r', [1])).isErr()).toBe(true);
    expect((await issueStates(gh, 'o/r', [1])).isErr()).toBe(true);
    expect(requests()).toBe(1);
  });
});
