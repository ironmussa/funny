import { describe, expect, test } from 'bun:test';

import { listRepoPRsWithToken, lookupPRsForBranchesWithToken } from '../git/github-pr-api.js';
import { createGithubGateway } from '../github-api/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

const TARGET = { owner: 'acme', repo: 'app', token: 'tok' };

interface Sent {
  authorization: string | null;
  query: string;
  variables: Record<string, unknown>;
}

/** A gateway over a GitHub that answers each GraphQL call with the next answer. */
function github(answers: Array<() => Response>) {
  const sent: Sent[] = [];
  const gateway = createGithubGateway({
    fetch: fakeFetch(async (url, init) => {
      expect(url).toBe('https://api.github.com/graphql');
      const body = JSON.parse(String(init?.body));
      sent.push({
        authorization: new Headers(init?.headers).get('authorization'),
        query: body.query,
        variables: body.variables,
      });
      const next = answers.shift();
      if (!next) throw new Error('unexpected GitHub call');
      return next();
    }),
  });
  return { gateway, sent };
}

const json =
  (body: unknown, init: ResponseInit = {}) =>
  () =>
    new Response(JSON.stringify(body), init);

const node = (number: number, headRefName: string, state = 'OPEN') => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state,
  headRefName,
});

describe('lookupPRsForBranchesWithToken', () => {
  test('asks for every branch in one call and answers each, null without a PR', async () => {
    const { gateway, sent } = github([
      json({ data: { repository: { b0: { nodes: [node(7, 'feat')] }, b1: { nodes: [] } } } }),
    ]);

    const answers = await lookupPRsForBranchesWithToken(TARGET, ['feat', 'fork:fix'], gateway);

    expect([...answers._unsafeUnwrap()]).toEqual([
      ['feat', { prNumber: 7, prUrl: 'https://github.com/acme/app/pull/7', prState: 'OPEN' }],
      ['fork:fix', null],
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.authorization).toBe('Bearer tok');
    // Branch names travel as variables, never inside the query text.
    expect(sent[0]?.variables).toEqual({ owner: 'acme', name: 'app', b0: 'feat', b1: 'fix' });
    expect(sent[0]?.query).not.toContain('feat');
  });

  test('no branch asks nothing', async () => {
    const { gateway, sent } = github([]);
    expect((await lookupPRsForBranchesWithToken(TARGET, [], gateway))._unsafeUnwrap().size).toBe(0);
    expect(sent).toHaveLength(0);
  });

  test('a refusal, a GraphQL error and a missing branch each fail the whole batch', async () => {
    const failures = [
      json({ message: 'Bad credentials' }, { status: 401 }),
      json({ data: { repository: null }, errors: [{ message: 'Could not resolve repository' }] }),
      json({ data: { repository: { b0: { nodes: [] } } } }),
    ];
    const messages: string[] = [];
    for (const failure of failures) {
      const { gateway } = github([failure]);
      const result = await lookupPRsForBranchesWithToken(TARGET, ['a', 'b'], gateway);
      messages.push(result._unsafeUnwrapErr().message);
    }

    expect(messages[0]).toContain('GitHub answered 401');
    expect(messages[1]).toContain('Could not resolve repository');
    expect(messages[2]).toContain('no answer for branch b');
  });

  test('a rate limit stops the next lookup before it reaches GitHub', async () => {
    const { gateway, sent } = github([
      json({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '30' } }),
    ]);

    const first = await lookupPRsForBranchesWithToken(TARGET, ['a'], gateway);
    const second = await lookupPRsForBranchesWithToken(TARGET, ['a'], gateway);

    expect(first._unsafeUnwrapErr().message).toContain('429');
    expect(second._unsafeUnwrapErr().message).toContain('429');
    expect(sent).toHaveLength(1);
  });
});

describe('listRepoPRsWithToken', () => {
  const page = (nodes: unknown[], endCursor: string | null) =>
    json({
      data: {
        repository: {
          pullRequests: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } },
        },
      },
    });

  test('reads every page and answers a branch with its newest PR', async () => {
    const { gateway, sent } = github([
      page([node(9, 'feat'), node(8, 'fix', 'MERGED')], 'c1'),
      page([node(3, 'feat', 'CLOSED')], null),
    ]);

    const listing = (await listRepoPRsWithToken(TARGET, 1000, gateway))._unsafeUnwrap();

    expect(listing.complete).toBe(true);
    expect(listing.prFor('feat')?.prNumber).toBe(9);
    expect(listing.prFor('me:fix')?.prState).toBe('MERGED');
    expect(listing.prFor('none')).toBeNull();
    expect(sent.map((s) => s.variables.after)).toEqual([null, 'c1']);
  });

  test('stops at its limit and says the listing is not complete', async () => {
    const { gateway, sent } = github([page([node(9, 'feat')], 'c1')]);

    const listing = (await listRepoPRsWithToken(TARGET, 100, gateway))._unsafeUnwrap();

    expect(listing.complete).toBe(false);
    expect(sent).toHaveLength(1);
  });

  test('a page that fails fails the listing', async () => {
    const { gateway } = github([page([node(9, 'feat')], 'c1'), json({}, { status: 502 })]);
    const result = await listRepoPRsWithToken(TARGET, 1000, gateway);
    expect(result._unsafeUnwrapErr().message).toContain('502');
  });
});
