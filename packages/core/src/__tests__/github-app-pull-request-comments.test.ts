import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import {
  canWriteToRepo,
  commentOnPullRequest,
  createRepoGithub,
  listPullRequestComments,
  replyToReviewComment,
} from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

/** A GitHub answering by path, recording the calls. */
function github(answer: (path: string) => { status?: number; body: unknown }) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchImpl = fakeFetch(async (url, init) => {
    const path = url.replace('https://api.github.com', '');
    calls.push({
      method: init?.method ?? 'GET',
      path,
      body: JSON.parse(String(init?.body ?? 'null')),
    });
    const { status = 200, body } = answer(path);
    return new Response(JSON.stringify(body), { status });
  });
  return { github: createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }), calls };
}

describe('listPullRequestComments', () => {
  test('reads reviews, inline comments and the conversation as one list, oldest first', async () => {
    const { github: gh } = github((path) => {
      if (path.startsWith('/repos/o/r/pulls/7/reviews')) {
        return {
          body: [
            {
              id: 1,
              user: { login: 'ana', type: 'User' },
              body: 'Please rename',
              state: 'CHANGES_REQUESTED',
              submitted_at: '2026-12-01T10:00:02Z',
              html_url: 'https://github.com/o/r/pull/7#review-1',
            },
            // A draft review is not on the pull request yet.
            { id: 2, user: { login: 'ana' }, body: 'draft', state: 'PENDING', html_url: 'x' },
          ],
        };
      }
      if (path.startsWith('/repos/o/r/pulls/7/comments')) {
        return {
          body: [
            {
              id: 10,
              user: { login: 'bot[bot]', type: 'Bot' },
              body: 'nit',
              created_at: '2026-12-01T10:00:01Z',
              html_url: 'u10',
              path: 'src/a.ts',
              line: 4,
              in_reply_to_id: null,
            },
          ],
        };
      }
      return {
        body: [
          {
            id: 20,
            user: { login: 'leo', type: 'User' },
            body: 'why?',
            created_at: '2026-12-01T10:00:03Z',
            html_url: 'u20',
          },
        ],
      };
    });
    const listed = await listPullRequestComments(gh, 'o/r', 7);
    expect(listed._unsafeUnwrap().map((c) => [c.kind, c.id, c.author, c.authorType])).toEqual([
      ['review_comment', 10, 'bot[bot]', 'Bot'],
      ['review', 1, 'ana', 'User'],
      ['issue_comment', 20, 'leo', 'User'],
    ]);
    expect(listed._unsafeUnwrap()[0]).toMatchObject({ path: 'src/a.ts', line: 4 });
    expect(listed._unsafeUnwrap()[1]).toMatchObject({ reviewState: 'CHANGES_REQUESTED' });
  });

  test('reads every page of a long list', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      user: { login: 'ana' },
      body: 'x',
      created_at: '2026-12-01T10:00:00Z',
      html_url: 'u',
    }));
    const { github: gh, calls } = github((path) => {
      if (!path.startsWith('/repos/o/r/issues/7/comments')) return { body: [] };
      return { body: path.endsWith('&page=1') ? full : full.slice(0, 3) };
    });
    const listed = await listPullRequestComments(gh, 'o/r', 7);
    expect(listed._unsafeUnwrap()).toHaveLength(103);
    expect(calls.filter((call) => call.path.includes('/issues/7/comments'))).toHaveLength(2);
  });
});

describe('canWriteToRepo', () => {
  test.each([
    ['write', true],
    ['admin', true],
    ['read', false],
    ['none', false],
  ])('%s access answers %p', async (permission, expected) => {
    const { github: gh } = github(() => ({ body: { permission } }));
    expect((await canWriteToRepo(gh, 'o/r', 'ana'))._unsafeUnwrap()).toBe(expected);
  });

  test('a maintainer may write', async () => {
    const { github: gh } = github(() => ({ body: { permission: 'write', role_name: 'maintain' } }));
    expect((await canWriteToRepo(gh, 'o/r', 'ana'))._unsafeUnwrap()).toBe(true);
  });

  test('a login that is no collaborator may not write', async () => {
    const { github: gh } = github(() => ({ status: 404, body: { message: 'Not Found' } }));
    expect((await canWriteToRepo(gh, 'o/r', 'ana'))._unsafeUnwrap()).toBe(false);
  });

  test('another refusal is an error', async () => {
    const { github: gh } = github(() => ({ status: 500, body: { message: 'boom' } }));
    expect((await canWriteToRepo(gh, 'o/r', 'ana')).isErr()).toBe(true);
  });
});

describe('replies', () => {
  test('an inline comment is answered in its own thread', async () => {
    const { github: gh, calls } = github(() => ({ status: 201, body: { id: 1 } }));
    await replyToReviewComment(gh, 'o/r', 7, 10, 'done');
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/repos/o/r/pulls/7/comments/10/replies',
      body: { body: 'done' },
    });
  });

  test('anything else is answered in the conversation', async () => {
    const { github: gh, calls } = github(() => ({ status: 201, body: { id: 1 } }));
    await commentOnPullRequest(gh, 'o/r', 7, 'hi');
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/repos/o/r/issues/7/comments',
      body: { body: 'hi' },
    });
  });
});
