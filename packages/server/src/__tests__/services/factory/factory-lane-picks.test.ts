/**
 * Picking a lane's commits onto another branch through GitHub's API (openspec
 * factory-lanes, D8): GitHub has no cherry-pick endpoint, so a pick moves the
 * branch to a commit with its tree and the picked commit's parent, merges the
 * picked commit there, and commits the merged tree on the branch's head.
 */
import { describe, expect, test } from 'bun:test';

import type { GithubCallError, RepoGithub } from '@funny/core/github-app';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { createFactoryLanePicks } from '../../../services/factory/github/factory-lane-picks.js';

const PICKED = 'c'.repeat(40);

/** A GitHub that answers the pick's calls and records them. */
function fakeGithub(opts: { merge: 'merged' | 'conflict' | 'same-tree' }) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  let made = 0;
  const headCommit = { sha: 'head-sha', tree: { sha: 'head-tree' }, message: 'm', parents: [] };
  const pickedCommit = {
    sha: PICKED,
    tree: { sha: 'picked-tree' },
    message: 'fix: one (#12)',
    author: { name: 'Ada', email: 'ada@example.com', date: '2026-11-20T10:00:00Z' },
    parents: [{ sha: 'parent-sha' }],
  };
  const mergeAnswer = () =>
    opts.merge === 'conflict'
      ? { status: 409 }
      : { commit: { tree: { sha: opts.merge === 'same-tree' ? 'head-tree' : 'merged-tree' } } };
  /** Each call the pick makes, by method and the end of its path. */
  const routes: Array<[string, string, () => unknown]> = [
    ['GET', '/git/ref/heads/factory/finish/x', () => ({ object: { sha: 'head-sha' } })],
    ['GET', '/git/commits/head-sha', () => headCommit],
    ['GET', `/git/commits/${PICKED}`, () => pickedCommit],
    ['POST', '/git/commits', () => ({ sha: `made-${++made}` })],
    ['PATCH', '', () => ({})],
    ['POST', '/merges', mergeAnswer],
  ];
  const answer = (method: string, path: string): unknown => {
    const route = routes.find(([m, end]) => m === method && path.endsWith(end));
    if (!route) throw new Error(`unexpected ${method} ${path}`);
    return route[2]();
  };
  const github: RepoGithub = {
    json: <T>(_repo: string, method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const value = answer(method, path) as { status?: number };
      if (value && value.status === 409) {
        return errAsync({ message: 'conflict', status: 409 }) as ResultAsync<T, GithubCallError>;
      }
      return okAsync(value as T);
    },
    text: () => okAsync(''),
  };
  return { picks: createFactoryLanePicks('acme/app', github), calls };
}

describe('lane picks over the GitHub API', () => {
  test("a clean pick commits the merged tree on the branch's head, with the -x line and the author", async () => {
    const { picks, calls } = fakeGithub({ merge: 'merged' });
    expect((await picks.cherryPick('factory/finish/x', PICKED))._unsafeUnwrap()).toBe('picked');

    const writes = calls.filter((c) => c.method !== 'GET');
    // The scratch commit: the branch's tree on the picked commit's parent.
    expect(writes[0]).toMatchObject({
      method: 'POST',
      body: { tree: 'head-tree', parents: ['parent-sha'] },
    });
    expect(writes[1]).toMatchObject({ method: 'PATCH', body: { sha: 'made-1', force: true } });
    expect(writes[2]).toMatchObject({
      method: 'POST',
      body: { base: 'factory/finish/x', head: PICKED },
    });
    // The pick: the merged tree on the branch's own head, one parent.
    expect(writes[3]).toMatchObject({
      method: 'POST',
      body: {
        tree: 'merged-tree',
        parents: ['head-sha'],
        message: `fix: one (#12)\n\n(cherry picked from commit ${PICKED})\n`,
        author: { name: 'Ada', email: 'ada@example.com' },
      },
    });
    expect(writes[4]).toMatchObject({ method: 'PATCH', body: { sha: 'made-2' } });
  });

  test('a pick that conflicts puts the branch back where it was', async () => {
    const { picks, calls } = fakeGithub({ merge: 'conflict' });
    expect((await picks.cherryPick('factory/finish/x', PICKED))._unsafeUnwrap()).toBe('conflict');
    const last = calls.at(-1)!;
    expect(last).toMatchObject({ method: 'PATCH', body: { sha: 'head-sha', force: true } });
  });

  test('a pick whose change the branch has already makes no commit', async () => {
    const { picks, calls } = fakeGithub({ merge: 'same-tree' });
    expect((await picks.cherryPick('factory/finish/x', PICKED))._unsafeUnwrap()).toBe('empty');
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { sha: 'head-sha' } });
  });

  test('pickedCommits reads the -x lines of the branch, and ownCommits leaves out merges', async () => {
    const other = 'd'.repeat(40);
    const github: RepoGithub = {
      json: <T>(_repo: string, _method: string, path: string) =>
        okAsync(
          (path.includes('compare/qa...factory/finish/x')
            ? {
                total_commits: 2,
                commits: [
                  {
                    sha: 'x1',
                    parents: [{ sha: 'p' }],
                    commit: { message: `a\n\n(cherry picked from commit ${PICKED})` },
                  },
                  { sha: 'x2', parents: [{ sha: 'p' }], commit: { message: 'no trailer' } },
                ],
              }
            : {
                total_commits: 3,
                commits: [
                  { sha: PICKED, parents: [{ sha: 'p' }], commit: { message: 'fix: one\n\nbody' } },
                  {
                    sha: 'm1',
                    parents: [{ sha: 'p' }, { sha: 'q' }],
                    commit: { message: 'Merge main' },
                  },
                  { sha: other, parents: [{ sha: 'p' }], commit: { message: 'fix: two' } },
                ],
              }) as T,
        ),
      text: () => okAsync(''),
    };
    const picks = createFactoryLanePicks('acme/app', github);
    expect([...(await picks.pickedCommits('qa', 'factory/finish/x'))._unsafeUnwrap()]).toEqual([
      PICKED,
    ]);
    expect((await picks.ownCommits('main', 'lane/x'))._unsafeUnwrap()).toEqual([
      { sha: PICKED, title: 'fix: one' },
      { sha: other, title: 'fix: two' },
    ]);
  });
});
