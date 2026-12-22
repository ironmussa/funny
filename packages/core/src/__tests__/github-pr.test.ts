import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { mocked } from '@funny/test-kit';

mock.module('../git/process.js', () => ({
  execute: vi.fn(),
  ProcessExecutionError: class ProcessExecutionError extends Error {},
}));

import {
  getPRForBranch,
  listRepoPRs,
  lookupPRForBranch,
  lookupPRsForBranches,
} from '../git/github.js';
import { execute } from '../git/process.js';

const mockExecute = mocked(execute);

describe('getPRForBranch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('queries all pull request states for a branch', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify([
        {
          number: 42,
          url: 'https://github.com/acme/repo/pull/42',
          state: 'MERGED',
          headRefName: 'feature/x',
        },
      ]),
      stderr: '',
    });

    const pr = await getPRForBranch('/repo', 'feature/x', { GH_TOKEN: 'ghs_test' });

    expect(pr).toEqual({
      prNumber: 42,
      prUrl: 'https://github.com/acme/repo/pull/42',
      prState: 'MERGED',
    });
    expect(mockExecute).toHaveBeenCalledWith(
      'gh',
      [
        'pr',
        'list',
        '--head',
        'feature/x',
        '--state',
        'all',
        '--json',
        'number,url,state,headRefName,headRefOid,baseRefName',
        '--limit',
        '10',
      ],
      { cwd: '/repo', timeout: 10_000, reject: false, env: { GH_TOKEN: 'ghs_test' } },
    );
  });

  test('ignores pull requests whose head branch does not exactly match', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify([
        {
          number: 50,
          url: 'https://github.com/acme/repo/pull/50',
          state: 'OPEN',
          headRefName: 'argenisleon/gol-771-sechigh-e3-logs',
        },
      ]),
      stderr: '',
    });

    const pr = await getPRForBranch('/repo', 'argenisleon/gol-770-sechigh-e2-helmet');

    expect(pr).toBeNull();
  });

  test('selects the exact branch when gh returns multiple candidates', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify([
        {
          number: 50,
          url: 'https://github.com/acme/repo/pull/50',
          state: 'OPEN',
          headRefName: 'argenisleon/gol-771-sechigh-e3-logs',
        },
        {
          number: 51,
          url: 'https://github.com/acme/repo/pull/51',
          state: 'OPEN',
          headRefName: 'argenisleon/gol-770-sechigh-e2-helmet',
        },
      ]),
      stderr: '',
    });

    const pr = await getPRForBranch('/repo', 'argenisleon/gol-770-sechigh-e2-helmet');

    expect(pr).toEqual({
      prNumber: 51,
      prUrl: 'https://github.com/acme/repo/pull/51',
      prState: 'OPEN',
    });
  });

  test('matches owner-qualified head filters by branch name', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify([
        {
          number: 52,
          url: 'https://github.com/acme/repo/pull/52',
          state: 'OPEN',
          headRefName: 'feature/x',
        },
      ]),
      stderr: '',
    });

    const pr = await getPRForBranch('/repo', 'acme:feature/x');

    expect(pr?.prNumber).toBe(52);
  });
});

describe('lookupPRForBranch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('tells a failed gh call apart from a branch without a PR', async () => {
    mockExecute.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'API rate limit exceeded',
    });
    const failed = await lookupPRForBranch('/repo', 'feature/x');
    expect(failed.isErr()).toBe(true);

    mockExecute.mockResolvedValueOnce({ exitCode: 0, stdout: '[]', stderr: '' });
    const none = await lookupPRForBranch('/repo', 'feature/x');
    expect(none.isOk() && none.value).toBeNull();
  });

  test('reports a timeout or spawn error and invalid output as failures', async () => {
    mockExecute.mockRejectedValueOnce(new Error('timed out'));
    expect((await lookupPRForBranch('/repo', 'feature/x')).isErr()).toBe(true);

    mockExecute.mockResolvedValueOnce({ exitCode: 0, stdout: 'not json', stderr: '' });
    expect((await lookupPRForBranch('/repo', 'feature/x')).isErr()).toBe(true);

    mockExecute.mockResolvedValueOnce({ exitCode: 0, stdout: '  \n', stderr: '' });
    expect((await lookupPRForBranch('/repo', 'feature/x')).isErr()).toBe(true);
  });

  test('getPRForBranch keeps reporting failures as no PR', async () => {
    mockExecute.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'auth required' });
    expect(await getPRForBranch('/repo', 'feature/x')).toBeNull();
  });
});

describe('listRepoPRs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const pr = (number: number, headRefName: string, state = 'OPEN') => ({
    number,
    url: `https://github.com/o/r/pull/${number}`,
    state,
    headRefName,
  });

  test('lists every PR state in one call and answers each branch like a --head lookup', async () => {
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      // Newest first: the newest PR of a head ref wins, as in lookupPRForBranch.
      stdout: JSON.stringify([
        pr(9, 'feat/a', 'OPEN'),
        pr(4, 'feat/a', 'CLOSED'),
        pr(3, 'fix/b', 'MERGED'),
      ]),
      stderr: '',
    });

    const result = await listRepoPRs('/repo', undefined, 10);

    expect(mockExecute.mock.calls[0][1]).toEqual([
      'pr',
      'list',
      '--state',
      'all',
      '--json',
      'number,url,state,headRefName,headRefOid,baseRefName',
      '--limit',
      '10',
    ]);
    const listing = result._unsafeUnwrap();
    expect(listing.prFor('feat/a')).toEqual({ prNumber: 9, prUrl: pr(9, '').url, prState: 'OPEN' });
    expect(listing.prFor('owner:fix/b')?.prState).toBe('MERGED');
    expect(listing.prFor('feat/none')).toBeNull();
    expect(listing.complete).toBe(true);
  });

  test('a listing that reaches its limit is not complete', async () => {
    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify([pr(2, 'a'), pr(1, 'b')]),
      stderr: '',
    });
    expect((await listRepoPRs('/repo', undefined, 2))._unsafeUnwrap().complete).toBe(false);
  });

  test('a failed or empty gh call is an error, not an empty listing', async () => {
    mockExecute.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'rate limit' });
    expect((await listRepoPRs('/repo')).isErr()).toBe(true);
    mockExecute.mockResolvedValueOnce({ exitCode: 0, stdout: ' ', stderr: '' });
    expect((await listRepoPRs('/repo')).isErr()).toBe(true);
  });
});

describe('lookupPRsForBranches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const node = (number: number, headRefName: string, state = 'OPEN') => ({
    number,
    url: `https://github.com/o/r/pull/${number}`,
    state,
    headRefName,
  });

  test('asks every branch in one GraphQL call, names as variables', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({
        data: {
          repository: {
            b0: { nodes: [node(641, 'feat/a', 'MERGED')] },
            b1: { nodes: [] },
          },
        },
      }),
      stderr: '',
    });

    const result = await lookupPRsForBranches('/repo', ['feat/a', 'me:feat/b']);

    expect(mockExecute).toHaveBeenCalledTimes(1);
    const args = mockExecute.mock.calls[0][1] as string[];
    expect(args.slice(0, 2)).toEqual(['api', 'graphql']);
    expect(args).toContain('b0=feat/a');
    expect(args).toContain('b1=feat/b'); // owner prefix dropped, like --head
    const query = args.find((a) => a.startsWith('query='))!;
    expect(query).not.toContain('feat/a');
    expect(result._unsafeUnwrap()).toEqual(
      new Map([
        ['feat/a', { prNumber: 641, prUrl: 'https://github.com/o/r/pull/641', prState: 'MERGED' }],
        ['me:feat/b', null],
      ]),
    );
  });

  test('a PR whose head ref differs is not the branch PR', async () => {
    mockExecute.mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify({ data: { repository: { b0: { nodes: [node(1, 'other')] } } } }),
      stderr: '',
    });

    const result = await lookupPRsForBranches('/repo', ['feat/a']);

    expect(result._unsafeUnwrap().get('feat/a')).toBeNull();
  });

  test('a gh failure or a missing alias fails the whole batch', async () => {
    mockExecute.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'rate limited' });
    expect((await lookupPRsForBranches('/repo', ['a', 'b'])).isErr()).toBe(true);

    mockExecute.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({ data: { repository: { b0: { nodes: [] } } } }),
      stderr: '',
    });
    expect((await lookupPRsForBranches('/repo', ['a', 'b'])).isErr()).toBe(true);
  });
});
