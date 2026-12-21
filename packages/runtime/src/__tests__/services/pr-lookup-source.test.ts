import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

const core = {
  execute: vi.fn(),
  gitRead: vi.fn(),
  listRepoPRs: vi.fn(),
  listRepoPRsWithToken: vi.fn(),
  lookupPRForBranch: vi.fn(),
  lookupPRsForBranches: vi.fn(),
  lookupPRsForBranchesWithToken: vi.fn(),
};
mock.module('@funny/core/git', () => core);
mock.module('../../lib/telemetry.js', () => ({ metric: vi.fn() }));

import {
  githubRepoOfRemotes,
  listRepoPRs,
  lookupPRForBranch,
  lookupPRsForBranches,
  resetPRLookupSourceForTests,
} from '../../services/pr-lookup-source.js';

const PR = { prNumber: 7, prUrl: 'https://github.com/acme/app/pull/7', prState: 'OPEN' as const };
const ORIGIN = 'remote.origin.url git@github.com:acme/app.git\n';

/** The checkout's remotes, as `git config --get-regexp` prints them. */
function remotes(stdout: string | null) {
  core.gitRead.mockResolvedValue(
    stdout === null ? { exitCode: 1, stdout: '', stderr: '' } : { exitCode: 0, stdout, stderr: '' },
  );
}

/** What `gh auth token` answers. */
function ghLogin(token: string | null) {
  core.execute.mockResolvedValue({ exitCode: token ? 0 : 1, stdout: token ?? '', stderr: '' });
}

describe('githubRepoOfRemotes', () => {
  test('picks the remote gh would: set-default, then upstream, github, origin', () => {
    const fork = 'remote.origin.url https://github.com/me/app.git\n';
    const upstream = 'remote.upstream.url https://github.com/acme/app\n';

    expect(githubRepoOfRemotes(fork)).toEqual({ owner: 'me', repo: 'app' });
    expect(githubRepoOfRemotes(fork + upstream)).toEqual({ owner: 'acme', repo: 'app' });
    expect(githubRepoOfRemotes(`${fork}${upstream}remote.origin.gh-resolved base\n`)).toEqual({
      owner: 'me',
      repo: 'app',
    });
    expect(githubRepoOfRemotes(`${fork}remote.origin.gh-resolved other/place\n`)).toEqual({
      owner: 'other',
      repo: 'place',
    });
  });

  test('a repository that is not on github.com has no API target', () => {
    expect(githubRepoOfRemotes('remote.origin.url git@ghe.corp.example:acme/app.git\n')).toBeNull();
    expect(githubRepoOfRemotes('')).toBeNull();
  });
});

describe('pr-lookup-source', () => {
  beforeEach(() => {
    resetPRLookupSourceForTests();
    for (const fn of Object.values(core)) fn.mockReset();
    core.lookupPRsForBranchesWithToken.mockImplementation(() => okAsync(new Map([['feat', PR]])));
    core.lookupPRsForBranches.mockImplementation(() => okAsync(new Map([['feat', PR]])));
    core.lookupPRForBranch.mockImplementation(() => okAsync(PR));
  });

  test("a github.com project is asked through the API with the caller's token", async () => {
    remotes(ORIGIN);

    const pr = await lookupPRForBranch('/repo', 'feat', { GH_TOKEN: 'mine' });

    expect(pr._unsafeUnwrap()).toEqual(PR);
    expect(core.lookupPRsForBranchesWithToken).toHaveBeenCalledWith(
      { owner: 'acme', repo: 'app', token: 'mine' },
      ['feat'],
    );
    expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    expect(core.execute).not.toHaveBeenCalled();
  });

  test("without a caller token it uses gh's login, asked once for several lookups", async () => {
    remotes(ORIGIN);
    ghLogin('from-gh\n');
    const onStart = vi.fn();

    await lookupPRsForBranches('/repo', ['feat'], undefined, onStart);
    await lookupPRsForBranches('/repo', ['feat']);

    expect(core.lookupPRsForBranchesWithToken.mock.calls[0]?.[0]).toMatchObject({
      token: 'from-gh',
    });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(core.execute).toHaveBeenCalledTimes(1);
  });

  test('a project off github.com, or without any token, is asked with gh', async () => {
    remotes('remote.origin.url git@ghe.corp.example:acme/app.git\n');
    await lookupPRForBranch('/enterprise', 'feat', { GH_TOKEN: 'mine' });
    expect(core.lookupPRForBranch).toHaveBeenCalledWith('/enterprise', 'feat', {
      GH_TOKEN: 'mine',
    });

    remotes(ORIGIN);
    ghLogin(null);
    await lookupPRsForBranches('/repo', ['feat']);
    expect(core.lookupPRsForBranches).toHaveBeenCalledTimes(1);

    remotes(null);
    core.listRepoPRs.mockImplementation(() => okAsync({ prFor: () => null, complete: true }));
    await listRepoPRs('/no-remote', { GH_TOKEN: 'mine' });
    expect(core.listRepoPRs).toHaveBeenCalledWith('/no-remote', { GH_TOKEN: 'mine' });

    expect(core.lookupPRsForBranchesWithToken).not.toHaveBeenCalled();
  });

  test('the listing goes through the API for a github.com project', async () => {
    remotes(ORIGIN);
    core.listRepoPRsWithToken.mockImplementation(() =>
      okAsync({ prFor: () => PR, complete: true }),
    );

    const listing = await listRepoPRs('/repo', { GH_TOKEN: 'mine' });

    expect(listing._unsafeUnwrap().prFor('feat')).toEqual(PR);
    expect(core.listRepoPRsWithToken).toHaveBeenCalledWith({
      owner: 'acme',
      repo: 'app',
      token: 'mine',
    });
    expect(core.listRepoPRs).not.toHaveBeenCalled();
  });
});
