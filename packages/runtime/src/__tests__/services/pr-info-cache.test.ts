import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { processError } from '@funny/shared/errors';
import { waitFor } from '@funny/test-kit';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const core = (() => ({
  lookupPRForBranch: vi.fn(),
  lookupPRsForBranches: vi.fn(),
  listRepoPRs: vi.fn(),
}))();
mock.module('../../services/pr-lookup-source.js', () => core);

import {
  resetPRInfoCacheForTests,
  getCachedPR,
  getLastKnownPR,
  getListedPR,
  getPRInfoCached,
  invalidatePRInfo,
  prInfoCacheSize,
  schedulePRLookup,
  schedulePRLookups,
  setPRBatchWindowForTests,
} from '../../services/pr-info-cache.js';

const PR = { prNumber: 7, prUrl: 'https://github.com/o/r/pull/7', prState: 'OPEN' as const };

/** A lookup that resolves when `resolve` is called, like a slow `gh` call. */
function deferredLookup() {
  let resolve!: (value: typeof PR | null) => void;
  const promise = new Promise<typeof PR | null>((r) => (resolve = r));
  return { lookup: ResultAsync.fromSafePromise(promise), resolve };
}

describe('pr-info-cache', () => {
  beforeEach(() => {
    resetPRInfoCacheForTests();
    setPRBatchWindowForTests(null);
    core.lookupPRForBranch.mockReset();
    core.listRepoPRs.mockReset();
    core.lookupPRsForBranches.mockReset();
  });

  test('repeated status refreshes reuse one gh lookup', async () => {
    core.lookupPRForBranch.mockImplementation(() => okAsync(PR));

    expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR);
    expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR);
    expect(core.lookupPRForBranch).toHaveBeenCalledTimes(1);
  });

  test('concurrent callers share the in-flight lookup', async () => {
    const { lookup, resolve } = deferredLookup();
    core.lookupPRForBranch.mockReturnValue(lookup);

    const a = getPRInfoCached('/repo', 'feat');
    const b = getPRInfoCached('/repo', 'feat');
    const onUpdate = vi.fn();
    schedulePRLookup({ projectPath: '/repo', branch: 'feat', onUpdate });
    resolve(null);

    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(core.lookupPRForBranch).toHaveBeenCalledTimes(1);
    expect(getCachedPR('/repo', 'feat')).toBeNull(); // a confirmed "no PR" is cached
  });

  test('a scheduled lookup that joins one in flight still reports its result', async () => {
    const { lookup, resolve } = deferredLookup();
    core.lookupPRForBranch.mockReturnValue(lookup);

    const first = getPRInfoCached('/repo', 'feat');
    const onUpdate = vi.fn();
    schedulePRLookup({ projectPath: '/repo', branch: 'feat', onUpdate });
    resolve(PR);
    await first;
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith(PR));
    expect(core.lookupPRForBranch).toHaveBeenCalledTimes(1);
  });

  test('a failed gh lookup (rate limit, auth, timeout) is not cached as "no PR"', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch
        .mockReturnValueOnce(errAsync(processError('gh pr list failed', 1, 'API rate limit')))
        .mockImplementation(() => okAsync(PR));

      expect(await getPRInfoCached('/repo', 'feat')).toBeNull();
      expect(getCachedPR('/repo', 'feat')).toBeUndefined();
      vi.advanceTimersByTime(30_001);
      expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR);
    } finally {
      vi.useRealTimers();
    }
  });

  test('after a failed lookup the branch is not retried until the backoff passes', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch
        .mockReturnValueOnce(okAsync(PR))
        .mockReturnValueOnce(errAsync(processError('gh pr list failed', 1, 'timed out')))
        .mockImplementation(() => okAsync(PR));

      await getPRInfoCached('/repo', 'feat');
      vi.advanceTimersByTime(5 * 60_000 + 1); // expired: the next call revalidates
      expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR); // fails, last known shown

      const onUpdate = vi.fn();
      schedulePRLookup({ projectPath: '/repo', branch: 'feat', onUpdate });
      expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR);
      expect(core.lookupPRForBranch).toHaveBeenCalledTimes(2); // no retry while backing off
      expect(onUpdate).not.toHaveBeenCalled();

      vi.advanceTimersByTime(30_001);
      await getPRInfoCached('/repo', 'feat');
      expect(core.lookupPRForBranch).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a merged PR stays fresh longer than an open one', async () => {
    vi.useFakeTimers();
    try {
      const merged = { ...PR, prState: 'MERGED' as const };
      core.lookupPRForBranch.mockImplementation(() => okAsync(merged));
      await getPRInfoCached('/repo', 'done');
      vi.advanceTimersByTime(5 * 60_000);
      expect(getCachedPR('/repo', 'done')).toEqual(merged);
      expect(core.lookupPRForBranch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Regression: the lists asked GitHub about every idle branch each 5 minutes.
  test('a list asks less and less often about a branch that still has no PR', async () => {
    vi.useFakeTimers();
    try {
      const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000);
      core.lookupPRForBranch.mockImplementation(() => okAsync(null));
      const listed = () => getListedPR('/repo', 'idle');

      await getPRInfoCached('/repo', 'idle');
      minutes(5);
      expect(listed()).toBeUndefined();
      await schedulePRLookup({ projectPath: '/repo', branch: 'idle' });
      minutes(9);
      expect(listed()).toBeNull();
      expect(getCachedPR('/repo', 'idle')).toBeUndefined(); // the open thread still asks
      minutes(1);
      expect(listed()).toBeUndefined();
      for (let i = 0; i < 3; i++) {
        await schedulePRLookup({ projectPath: '/repo', branch: 'idle' });
        minutes(19);
        expect(listed()).toBeNull();
        minutes(1);
        expect(listed()).toBeUndefined(); // never longer than 20 minutes
      }

      core.lookupPRForBranch.mockImplementation(() => okAsync(PR));
      await schedulePRLookup({ projectPath: '/repo', branch: 'idle' });
      minutes(5);
      expect(listed()).toBeUndefined(); // an open PR is asked about as before
    } finally {
      vi.useRealTimers();
    }
  });

  test('a merged PR is kept for the whole session, until invalidated', async () => {
    vi.useFakeTimers();
    try {
      const merged = { ...PR, prState: 'MERGED' as const };
      core.lookupPRForBranch.mockImplementation((_path: string, branch: string) =>
        okAsync(branch === 'done' ? merged : PR),
      );
      await getPRInfoCached('/repo', 'done');
      vi.advanceTimersByTime(24 * 60 * 60_000);
      await getPRInfoCached('/repo', 'other'); // storing another answer sweeps old ones
      expect(getCachedPR('/repo', 'done')).toEqual(merged);
      expect(await getPRInfoCached('/repo', 'done')).toEqual(merged);
      expect(core.lookupPRForBranch).toHaveBeenCalledTimes(2); // 'done' once, 'other' once

      invalidatePRInfo('done');
      expect(getCachedPR('/repo', 'done')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a closed PR is still dropped once too old to show', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch.mockImplementation(() =>
        okAsync({ ...PR, prState: 'CLOSED' as const }),
      );
      await getPRInfoCached('/repo', 'gone');
      vi.advanceTimersByTime(30 * 60_000);
      expect(getLastKnownPR('/repo', 'gone')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('invalidatePRInfo drops the branch so a newly created PR shows at once', async () => {
    core.lookupPRForBranch.mockReturnValueOnce(okAsync(null)).mockImplementation(() => okAsync(PR));

    expect(await getPRInfoCached('/repo', 'feat')).toBeNull();
    invalidatePRInfo('feat');
    expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR);
    expect(core.lookupPRForBranch).toHaveBeenCalledTimes(2);
  });

  test('a lookup in flight during invalidation cannot write its stale answer back', async () => {
    const stale = deferredLookup();
    core.lookupPRForBranch.mockReturnValueOnce(stale.lookup).mockImplementation(() => okAsync(PR));

    const before = getPRInfoCached('/repo', 'feat'); // started before the PR existed
    invalidatePRInfo('feat'); // PR created meanwhile
    expect(await getPRInfoCached('/repo', 'feat')).toEqual(PR); // fresh lookup, not the old one

    stale.resolve(null); // the old lookup finishes late
    expect(await before).toBeNull();
    expect(getCachedPR('/repo', 'feat')).toEqual(PR);
  });

  test('entries expire after the TTL', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch.mockImplementation(() => okAsync(PR));
      await getPRInfoCached('/repo', 'feat');
      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(getCachedPR('/repo', 'feat')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('an expired entry stays readable as the last known PR, then is dropped', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch.mockImplementation(() => okAsync(PR));
      await getPRInfoCached('/repo', 'feat');
      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(getCachedPR('/repo', 'feat')).toBeUndefined(); // needs a revalidation
      expect(getLastKnownPR('/repo', 'feat')).toEqual(PR); // but can still be shown
      vi.advanceTimersByTime(30 * 60_000);
      expect(getLastKnownPR('/repo', 'feat')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test('answers too old to show are swept when a new one is stored', async () => {
    vi.useFakeTimers();
    try {
      core.lookupPRForBranch.mockImplementation(() => okAsync(PR));
      for (let i = 0; i < 5; i++) await getPRInfoCached('/repo', `old-${i}`);
      vi.advanceTimersByTime(30 * 60_000);
      await getPRInfoCached('/repo', 'new');
      expect(prInfoCacheSize()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('default branches (main, master) return null without calling gh', async () => {
    core.lookupPRForBranch.mockImplementation(() => okAsync(PR));

    expect(getCachedPR('/repo', 'master')).toBeNull();
    expect(getLastKnownPR('/repo', 'main')).toBeNull();
    expect(await getPRInfoCached('/repo', 'master')).toBeNull();
    expect(await getPRInfoCached('/repo', 'main')).toBeNull();

    const onUpdate = vi.fn();
    await schedulePRLookup({ projectPath: '/repo', branch: 'master', onUpdate });
    expect(onUpdate).toHaveBeenCalledWith(null);

    const onBulkUpdate = vi.fn();
    await schedulePRLookups({
      projectPath: '/repo',
      branches: ['main', 'master'],
      onUpdate: onBulkUpdate,
    });
    expect(onBulkUpdate).toHaveBeenCalledWith('main', null);
    expect(onBulkUpdate).toHaveBeenCalledWith('master', null);

    expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    expect(core.listRepoPRs).not.toHaveBeenCalled();
  });
});

describe('schedulePRLookups', () => {
  beforeEach(() => {
    resetPRInfoCacheForTests();
    setPRBatchWindowForTests(null);
    core.lookupPRForBranch.mockReset();
    core.lookupPRsForBranches.mockReset();
    core.listRepoPRs.mockReset();
  });

  const branches = (n: number) => Array.from({ length: n }, (_, i) => `b${i}`);
  /** A listing where only `b0` has a PR. */
  const listing = (complete = true) => ({
    prFor: (branch: string) => (branch === 'b0' ? PR : null),
    complete,
  });

  test('many uncached branches are answered by one listing, not one gh call each', async () => {
    core.listRepoPRs.mockReturnValue(okAsync(listing()));
    const onUpdate = vi.fn();

    schedulePRLookups({ projectPath: '/repo', branches: branches(1000), onUpdate });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1000));
    expect(core.listRepoPRs).toHaveBeenCalledTimes(1);
    expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith('b0', PR);
    expect(getCachedPR('/repo', 'b0')).toEqual(PR);
    expect(getCachedPR('/repo', 'b1')).toBeNull(); // a complete listing confirms "no PR"
  });

  test('settles once its lookups are stored, and never rejects', async () => {
    const { lookup, resolve } = deferredLookup();
    core.lookupPRForBranch.mockReturnValueOnce(lookup);
    core.lookupPRForBranch.mockReturnValueOnce(errAsync(processError('gh failed', 1, 'boom')));
    let settled = false;

    const done = schedulePRLookups({ projectPath: '/repo', branches: branches(2) }).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    resolve(PR);
    await done;

    expect(getCachedPR('/repo', 'b0')).toEqual(PR);
    expect(getCachedPR('/repo', 'b1')).toBeUndefined(); // the failure is not cached
  });

  test('a few branches are looked up together, not listed', async () => {
    setPRBatchWindowForTests(0);
    core.lookupPRsForBranches.mockImplementation((_cwd: string, names: string[]) =>
      okAsync(new Map(names.map((b) => [b, null]))),
    );
    const onUpdate = vi.fn();

    schedulePRLookups({ projectPath: '/repo', branches: branches(3), onUpdate });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(3));
    expect(core.lookupPRsForBranches).toHaveBeenCalledTimes(1);
    expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    expect(core.listRepoPRs).not.toHaveBeenCalled();
  });

  test('a dozen branches go out as one batch, not as a listing of every PR', async () => {
    setPRBatchWindowForTests(0);
    core.lookupPRsForBranches.mockImplementation((_cwd: string, names: string[]) =>
      okAsync(new Map(names.map((b) => [b, null]))),
    );

    await schedulePRLookups({ projectPath: '/repo', branches: branches(12) });

    expect(core.lookupPRsForBranches).toHaveBeenCalledTimes(1);
    expect(core.listRepoPRs).not.toHaveBeenCalled();
    expect(getCachedPR('/repo', 'b11')).toBeNull();
  });

  test('concurrent requests for one project share one listing', async () => {
    core.listRepoPRs.mockReturnValue(okAsync(listing()));

    schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
    schedulePRLookups({ projectPath: '/repo', branches: branches(100) });

    await waitFor(() => expect(getCachedPR('/repo', 'b99')).toBeNull());
    expect(core.listRepoPRs).toHaveBeenCalledTimes(1);
  });

  test('a listing cut at its limit leaves branches without a listed PR unknown', async () => {
    core.listRepoPRs.mockReturnValue(okAsync(listing(false)));
    const onUpdate = vi.fn();

    schedulePRLookups({ projectPath: '/repo', branches: branches(100), onUpdate });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('b0', PR));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(getCachedPR('/repo', 'b1')).toBeUndefined(); // may have an older PR
  });

  test('branches a cut listing did not name are not listed again for 20 minutes', async () => {
    vi.useFakeTimers();
    try {
      core.listRepoPRs.mockReturnValue(okAsync(listing(false)));
      const list = () => schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
      await list();
      await list();
      vi.advanceTimersByTime(19 * 60_000);
      core.lookupPRForBranch.mockReturnValue(okAsync(PR));
      await list(); // only b0's answer expired, and it is asked about alone
      expect(core.listRepoPRs).toHaveBeenCalledTimes(1);
      expect(core.lookupPRForBranch.mock.calls.map((call) => call[1])).toEqual(['b0']);
      expect(getListedPR('/repo', 'b1')).toBeUndefined(); // unknown, never "no PR"
      expect(getLastKnownPR('/repo', 'b1')).toBeUndefined();

      vi.advanceTimersByTime(60_000);
      await list();
      expect(core.listRepoPRs).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a branch no listing named is still looked up on its own, or among a few', async () => {
    core.listRepoPRs.mockReturnValue(okAsync(listing(false)));
    await schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
    core.lookupPRForBranch.mockImplementation(() => okAsync(PR));

    expect(await getPRInfoCached('/repo', 'b1')).toEqual(PR);
    await schedulePRLookups({ projectPath: '/repo', branches: ['b2'] });
    expect(getCachedPR('/repo', 'b2')).toEqual(PR);
  });

  test('a branch whose pull request was just created is asked about again', async () => {
    core.listRepoPRs.mockReturnValue(okAsync(listing(false)));
    await schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
    core.lookupPRForBranch.mockImplementation(() => okAsync(PR));

    invalidatePRInfo('b5');
    await schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
    expect(getCachedPR('/repo', 'b5')).toEqual(PR);
    expect(core.listRepoPRs).toHaveBeenCalledTimes(1);
  });

  test('a failed listing is not cached and backs off instead of retrying at once', async () => {
    core.listRepoPRs.mockReturnValue(errAsync(processError('gh pr list failed', 1, 'rate limit')));

    schedulePRLookups({ projectPath: '/repo', branches: branches(100) });
    await waitFor(() => expect(core.listRepoPRs).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    schedulePRLookups({ projectPath: '/repo', branches: branches(100) });

    expect(core.listRepoPRs).toHaveBeenCalledTimes(1);
    expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    expect(getCachedPR('/repo', 'b0')).toBeUndefined();
  });

  test('a listing that started before an invalidation stores nothing', async () => {
    let resolve!: (value: ReturnType<typeof listing>) => void;
    core.listRepoPRs.mockReturnValue(
      ResultAsync.fromSafePromise(new Promise<ReturnType<typeof listing>>((r) => (resolve = r))),
    );
    const onUpdate = vi.fn();

    schedulePRLookups({ projectPath: '/repo', branches: branches(100), onUpdate });
    invalidatePRInfo('b0'); // e.g. funny just created a PR for b0
    resolve(listing());
    await Promise.resolve();
    await Promise.resolve();

    expect(onUpdate).not.toHaveBeenCalled();
    expect(getCachedPR('/repo', 'b0')).toBeUndefined();
  });

  describe('lookups asked together share one GraphQL call', () => {
    beforeEach(() => setPRBatchWindowForTests(0));

    test('branches asked within the window are answered by one batch', async () => {
      core.lookupPRsForBranches.mockImplementation((_cwd: string, branches: string[]) =>
        okAsync(new Map(branches.map((b) => [b, b === 'a' ? PR : null]))),
      );

      const [a, b, c] = await Promise.all([
        getPRInfoCached('/repo', 'a'),
        getPRInfoCached('/repo', 'b'),
        getPRInfoCached('/repo', 'c'),
      ]);

      expect([a, b, c]).toEqual([PR, null, null]);
      expect(core.lookupPRsForBranches).toHaveBeenCalledTimes(1);
      expect(core.lookupPRsForBranches.mock.calls[0][1]).toEqual(['a', 'b', 'c']);
      expect(core.lookupPRForBranch).not.toHaveBeenCalled();
      expect(getCachedPR('/repo', 'b')).toBeNull();
    });

    test('a failed batch caches nothing and every branch backs off', async () => {
      core.lookupPRsForBranches.mockImplementation(() =>
        errAsync(processError('gh api graphql failed', 1, 'rate limited')),
      );

      const answers = await Promise.all([
        getPRInfoCached('/repo', 'a'),
        getPRInfoCached('/repo', 'b'),
      ]);

      expect(answers).toEqual([null, null]);
      expect(getCachedPR('/repo', 'a')).toBeUndefined();
      // In back-off: asking again does not call gh.
      expect(await getPRInfoCached('/repo', 'a')).toBeNull();
      expect(core.lookupPRsForBranches).toHaveBeenCalledTimes(1);
      expect(core.lookupPRForBranch).not.toHaveBeenCalled();
    });
  });
});
