/**
 * The factory's repository reads over a fake GitHub REST: a flow file is read
 * from the DEFAULT branch only (a copy on the run's or a pull request's branch
 * is never asked for), an absent file is null, and the agent's pull request is
 * found by its head branch.
 */
import { describe, expect, test } from 'bun:test';

import { createRepoGithub } from '@funny/core/github-app';
import { okAsync } from 'neverthrow';

import { readerBaseBranch } from '../../../services/factory/github/factory-github.js';
import { createFactoryRepoReads } from '../../../services/factory/github/factory-repo-reads.js';
import { fakeFetch } from '../../helpers/builders-services.js';

function readsOver(routes: Record<string, unknown>, targetBranch: string | null = null) {
  const calls: string[] = [];
  const fetchImpl = fakeFetch(async (url) => {
    const key = url.replace('https://api.github.com', '');
    calls.push(key);
    if (!(key in routes)) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(routes[key]), { status: 200 });
  });
  const github = createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl });
  return {
    reads: createFactoryRepoReads('o/r', github, async () => targetBranch),
    calls,
  };
}

const base64 = (text: string) => Buffer.from(text).toString('base64');
const flowPath = '.funny/workflows/issue-to-merge.yaml';

describe('factory repo reads', () => {
  test("a flow file is read at the default branch, never at a pull request's branch", async () => {
    const { reads, calls } = readsOver({
      '/repos/o/r': { default_branch: 'main' },
      [`/repos/o/r/contents/${flowPath}?ref=main`]: {
        encoding: 'base64',
        content: base64('name: from-main'),
      },
      // An edited copy on the PR branch exists, but nothing should ask for it.
      [`/repos/o/r/contents/${flowPath}?ref=factory%2Fissue-7`]: {
        encoding: 'base64',
        content: base64('name: from-pr'),
      },
    });

    expect((await reads.readDefaultBranchFile(flowPath))._unsafeUnwrap()).toBe('name: from-main');
    expect(calls).toEqual(['/repos/o/r', `/repos/o/r/contents/${flowPath}?ref=main`]);
  });

  test("a directory lists its files, or its subdirectories (a scorer's slug) when asked", async () => {
    const { reads } = readsOver({
      '/repos/o/r': { default_branch: 'main' },
      '/repos/o/r/contents/.funny/scorers?ref=main': [
        { name: 'quality', type: 'dir' },
        { name: 'README.md', type: 'file' },
      ],
    });
    expect((await reads.listDefaultBranchDir('.funny/scorers'))._unsafeUnwrap()).toEqual([
      'README.md',
    ]);
    expect((await reads.listDefaultBranchDir('.funny/scorers', 'dir'))._unsafeUnwrap()).toEqual([
      'quality',
    ]);
  });

  test('a file absent on the default branch is null, not an error', async () => {
    const { reads } = readsOver({ '/repos/o/r': { default_branch: 'main' } });
    expect((await reads.readDefaultBranchFile(flowPath))._unsafeUnwrap()).toBeNull();
  });

  test("the agent's pull request is found by its head branch in the repository", async () => {
    const { reads, calls } = readsOver({
      '/repos/o/r/pulls?head=o%3Afactory%2Fissue-7&state=open': [
        { number: 9, html_url: 'https://github.com/o/r/pull/9' },
      ],
    });
    expect((await reads.findPullRequest('factory/issue-7'))._unsafeUnwrap()).toEqual({
      number: 9,
      url: 'https://github.com/o/r/pull/9',
    });
    expect(calls).toHaveLength(1);
  });

  test("a branch's pull request in any state is found newest first, merged or closed too", async () => {
    const { reads } = readsOver({
      '/repos/o/r/pulls?head=o%3Afactory%2Fissue-7&state=all': [
        { number: 12, html_url: 'https://github.com/o/r/pull/12' },
      ],
    });
    expect((await reads.findPullRequest('factory/issue-7', 'all'))._unsafeUnwrap()).toEqual({
      number: 12,
      url: 'https://github.com/o/r/pull/12',
    });
  });

  test("the base is the repository's default branch when the factory names none", async () => {
    const { reads } = readsOver({ '/repos/o/r': { default_branch: 'main' } });
    expect((await reads.defaultBranch())._unsafeUnwrap()).toBe('main');
  });

  test('a configured base branch is where runs start, what ahead means, and still not where flows come from', async () => {
    const { reads, calls } = readsOver(
      {
        '/repos/o/r': { default_branch: 'main' },
        '/repos/o/r/compare/develop...factory/issue-7': { ahead_by: 2 },
        [`/repos/o/r/contents/${flowPath}?ref=main`]: {
          encoding: 'base64',
          content: base64('name: from-main'),
        },
      },
      'develop',
    );
    expect((await reads.defaultBranch())._unsafeUnwrap()).toBe('develop');
    expect((await reads.branchAhead('factory/issue-7'))._unsafeUnwrap()).toBe(true);
    expect(calls).not.toContain('/repos/o/r/compare/main...factory/issue-7');
    // Flows stay on the default branch: a feature branch cannot change what a run executes.
    expect((await reads.readDefaultBranchFile(flowPath))._unsafeUnwrap()).toBe('name: from-main');
  });

  test('a pull request found by its branch says which branch it merges into', async () => {
    const { reads } = readsOver({
      '/repos/o/r/pulls?head=o%3Afactory%2Fissue-7&state=open': [
        { number: 9, html_url: 'https://github.com/o/r/pull/9', base: { ref: 'main' } },
      ],
    });
    expect((await reads.findPullRequest('factory/issue-7'))._unsafeUnwrap()).toEqual({
      number: 9,
      url: 'https://github.com/o/r/pull/9',
      baseRef: 'main',
    });
  });

  // openspec factory-lanes, D3: the run's recorded base is what every read of "the base" answers.
  test("a reader for a run answers the run's base branch, not the factory's setting", async () => {
    const reader = { repo: 'o/r', ownerId: 'alice', projectId: 'p1' };
    let settingReads = 0;
    const setting = async () => {
      settingReads += 1;
      return 'develop';
    };
    const github = createRepoGithub({
      tokenFor: () => okAsync('tok'),
      fetch: fakeFetch(async () => new Response('{}')),
    });
    const runReads = createFactoryRepoReads('o/r', github, () =>
      readerBaseBranch({ ...reader, baseBranch: 'feature/a' }, setting),
    );

    // Answered without asking GitHub for the default branch, or the setting.
    expect((await runReads.defaultBranch())._unsafeUnwrap()).toBe('feature/a');
    expect(settingReads).toBe(0);

    // No run (the queue's checks, the sentinel): the factory's setting.
    expect(await readerBaseBranch(reader, setting)).toBe('develop');
    expect(await readerBaseBranch({ ...reader, baseBranch: null }, setting)).toBe('develop');
  });

  // openspec factory-lanes, D1: a lane's branch is cut from the branch the factory merges into.
  describe('ensureBranch', () => {
    function github(routes: Record<string, { status: number; body?: unknown }>) {
      const calls: Array<{ method: string; path: string; body?: unknown }> = [];
      const fetchImpl = fakeFetch(async (url, init) => {
        const path = url.replace('https://api.github.com', '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const answer = routes[`${method} ${path}`] ?? { status: 404 };
        return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
      });
      const reads = createFactoryRepoReads(
        'o/r',
        createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }),
        async () => 'dev',
      );
      return { reads, calls };
    }

    test('a branch that exists is left alone', async () => {
      const { reads, calls } = github({
        'GET /repos/o/r/git/ref/heads/feature/a': { status: 200, body: { object: { sha: 'x' } } },
      });
      expect((await reads.ensureBranch('feature/a'))._unsafeUnwrap()).toBe('exists');
      expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    });

    test('a missing branch is made from the head of the branch the factory merges into', async () => {
      const { reads, calls } = github({
        'GET /repos/o/r/git/ref/heads/dev': { status: 200, body: { object: { sha: 'dev-head' } } },
        'POST /repos/o/r/git/refs': { status: 201 },
      });
      expect((await reads.ensureBranch('feature/a'))._unsafeUnwrap()).toBe('created');
      expect(calls.at(-1)).toEqual({
        method: 'POST',
        path: '/repos/o/r/git/refs',
        body: { ref: 'refs/heads/feature/a', sha: 'dev-head' },
      });
    });

    test('a branch made by someone else meanwhile counts as existing', async () => {
      const { reads } = github({
        'GET /repos/o/r/git/ref/heads/dev': { status: 200, body: { object: { sha: 'dev-head' } } },
        'POST /repos/o/r/git/refs': { status: 422 },
      });
      expect((await reads.ensureBranch('feature/a'))._unsafeUnwrap()).toBe('exists');
    });

    test('a refusal is an error, not a branch', async () => {
      const { reads } = github({
        'GET /repos/o/r/git/ref/heads/dev': { status: 200, body: { object: { sha: 'dev-head' } } },
        'POST /repos/o/r/git/refs': { status: 403 },
      });
      expect((await reads.ensureBranch('feature/a')).isErr()).toBe(true);
    });
  });

  // Issue #604: whether a base branch exists, read only.
  describe('branchExists', () => {
    const over = (status: number) => {
      const calls: string[] = [];
      const fetchImpl = fakeFetch(async (url, init) => {
        calls.push(`${init?.method ?? 'GET'} ${url.replace('https://api.github.com', '')}`);
        return new Response(JSON.stringify({ object: { sha: 'x' } }), { status });
      });
      const reads = createFactoryRepoReads(
        'o/r',
        createRepoGithub({ tokenFor: () => okAsync('tok'), fetch: fetchImpl }),
      );
      return { reads, calls };
    };

    test('a branch GitHub has exists, and nothing is written', async () => {
      const { reads, calls } = over(200);
      expect((await reads.branchExists('feature/a'))._unsafeUnwrap()).toBe(true);
      expect(calls).toEqual(['GET /repos/o/r/git/ref/heads/feature/a']);
    });

    test('a 404 is a missing branch, and nothing is made', async () => {
      const { reads, calls } = over(404);
      expect((await reads.branchExists('gone'))._unsafeUnwrap()).toBe(false);
      expect(calls.every((call) => call.startsWith('GET '))).toBe(true);
    });

    test('another failure is an error, never "missing"', async () => {
      const { reads } = over(500);
      expect((await reads.branchExists('feature/a')).isErr()).toBe(true);
    });
  });

  // openspec factory-lanes, D5: whether what a run merged is in another branch.
  test('a branch contains a commit when the commit is behind it or identical to it', async () => {
    const { reads } = readsOver({
      '/repos/o/r/compare/feature/a...in': { status: 'behind' },
      '/repos/o/r/compare/feature/a...head': { status: 'identical' },
      '/repos/o/r/compare/feature/a...out': { status: 'diverged' },
      '/repos/o/r/compare/feature/a...new': { status: 'ahead' },
    });
    expect((await reads.branchContains('feature/a', 'in'))._unsafeUnwrap()).toBe(true);
    expect((await reads.branchContains('feature/a', 'head'))._unsafeUnwrap()).toBe(true);
    expect((await reads.branchContains('feature/a', 'out'))._unsafeUnwrap()).toBe(false);
    expect((await reads.branchContains('feature/a', 'new'))._unsafeUnwrap()).toBe(false);
  });

  test('a merged pull request names the commit its merge made; an open one names none', async () => {
    const { reads } = readsOver({
      '/repos/o/r/pulls/9': { merged: true, merge_commit_sha: 'abc' },
      '/repos/o/r/pulls/10': { merged: false, merge_commit_sha: 'test-merge' },
    });
    expect((await reads.mergeCommit(9))._unsafeUnwrap()).toBe('abc');
    expect((await reads.mergeCommit(10))._unsafeUnwrap()).toBeNull();
  });

  test('caches defaultBranch across readers sharing a FactoryRepoReadCache', async () => {
    const cache = {
      defaultBranches: new Map<string, { value: string; expiresAt: number }>(),
      defaultBranchInflight: new Map(),
    };
    const calls: string[] = [];
    const github = createRepoGithub({
      tokenFor: () => okAsync('tok'),
      fetch: fakeFetch(async (url) => {
        calls.push(url.replace('https://api.github.com', ''));
        return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });
      }),
    });
    const first = createFactoryRepoReads('o/r', github, async () => null, cache);
    const second = createFactoryRepoReads('o/r', github, async () => null, cache);

    expect((await first.defaultBranch())._unsafeUnwrap()).toBe('main');
    expect((await second.defaultBranch())._unsafeUnwrap()).toBe('main');
    expect(calls).toEqual(['/repos/o/r']);
  });

  describe("the default branch's name is known (issue #777)", () => {
    const SHA = 'c'.repeat(40);
    /** GitHub over `routes`, with the branch's name already read by another reader. */
    function knowing(routes: Record<string, unknown>) {
      const calls: string[] = [];
      const github = createRepoGithub({
        tokenFor: () => okAsync('tok'),
        fetch: fakeFetch(async (url) => {
          const key = url.replace('https://api.github.com', '');
          calls.push(key);
          return key in routes
            ? Response.json(routes[key])
            : new Response('not found', { status: 404 });
        }),
      });
      const cache = {
        defaultBranches: new Map([['o/r', { value: 'main', expiresAt: Date.now() + 60_000 }]]),
      };
      return { reads: createFactoryRepoReads('o/r', github, async () => null, cache), calls };
    }

    test('the head asks only for the commit, every time', async () => {
      const { reads, calls } = knowing({
        '/repos/o/r': { default_branch: 'main' },
        '/repos/o/r/commits/HEAD': { sha: SHA },
      });
      const head = { branch: 'main', sha: SHA };
      expect((await reads.defaultBranchHead())._unsafeUnwrap()).toEqual(head);
      expect((await reads.defaultBranchHead())._unsafeUnwrap()).toEqual(head);
      expect(calls).toEqual(['/repos/o/r/commits/HEAD', '/repos/o/r/commits/HEAD']);
    });

    test('a file and a directory are asked at that branch, with no other request', async () => {
      const file = `/repos/o/r/contents/${flowPath}?ref=main`;
      const dir = '/repos/o/r/contents/.funny/workflows?ref=main';
      const { reads, calls } = knowing({
        '/repos/o/r': { default_branch: 'main' },
        [file]: { encoding: 'base64', content: base64('name: x') },
        [dir]: [{ name: 'a.yaml', type: 'file' }],
      });
      expect((await reads.readDefaultBranchFile(flowPath))._unsafeUnwrap()).toBe('name: x');
      const names = (await reads.listDefaultBranchDir('.funny/workflows'))._unsafeUnwrap();
      expect(names).toEqual(['a.yaml']);
      expect(calls).toEqual([file, dir]);
    });

    test("one reader's refusal is not given to another that asks at the same time", async () => {
      const cache = { defaultBranches: new Map<string, { value: string; expiresAt: number }>() };
      const headAs = (answer: () => Response) =>
        createFactoryRepoReads(
          'o/r',
          createRepoGithub({
            tokenFor: () => okAsync('t'),
            fetch: fakeFetch(async () => answer()),
          }),
          async () => null,
          cache,
        ).defaultBranchHead();
      const [refused, allowed] = await Promise.all([
        headAs(() => new Response('not found', { status: 404 })),
        headAs(() => Response.json({ default_branch: 'main', sha: SHA })),
      ]);
      expect(refused.isErr()).toBe(true);
      expect(allowed._unsafeUnwrap()).toEqual({ branch: 'main', sha: SHA });
    });
  });

  describe('the definition at the default branch head (the factory settings read it)', () => {
    const SHA = 'a'.repeat(40);
    const file = { encoding: 'base64', content: base64('version: 1') };

    test('the branch and its commit are asked together, not one after the other', async () => {
      const calls: string[] = [];
      const waiting: Array<() => void> = [];
      const github = createRepoGithub({
        tokenFor: () => okAsync('tok'),
        fetch: fakeFetch(async (url) => {
          calls.push(url.replace('https://api.github.com', ''));
          await new Promise<void>((resolve) => waiting.push(resolve));
          return Response.json({ default_branch: 'main', sha: SHA });
        }),
      });
      const head = createFactoryRepoReads('o/r', github).defaultBranchHead();
      await Bun.sleep(5);

      expect([...calls].sort()).toEqual(['/repos/o/r', '/repos/o/r/commits/HEAD']);
      for (const answer of waiting) answer();
      expect((await head)._unsafeUnwrap()).toEqual({ branch: 'main', sha: SHA });
    });

    test('a file at a commit is asked of GitHub once', async () => {
      const path = `/repos/o/r/contents/.funny/factory.yaml?ref=${SHA}`;
      const { reads, calls } = readsOver({ [path]: file });
      for (const _ of [1, 2]) {
        const read = await reads.readFileAt('.funny/factory.yaml', SHA);
        expect(read._unsafeUnwrap()).toBe('version: 1');
      }
      expect(calls).toEqual([path]);
    });

    test('a file on a branch is asked every time: a branch moves', async () => {
      const path = '/repos/o/r/contents/.funny/factory.yaml?ref=main';
      const { reads, calls } = readsOver({ [path]: file });
      await reads.readFileAt('.funny/factory.yaml', 'main');
      await reads.readFileAt('.funny/factory.yaml', 'main');
      expect(calls).toEqual([path, path]);
    });

    test('a file absent at a commit is asked again: the access may have been missing', async () => {
      const { reads, calls } = readsOver({});
      await reads.readFileAt('.funny/factory.yaml', SHA);
      await reads.readFileAt('.funny/factory.yaml', SHA);
      expect(calls).toHaveLength(2);
    });
  });
});
