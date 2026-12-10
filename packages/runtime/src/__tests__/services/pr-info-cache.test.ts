import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { processError } from '@funny/shared/errors';
import { waitFor } from '@funny/test-kit';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const core = (() => ({ lookupPRForBranch: vi.fn() }))();
mock.module('@funny/core/git', () => core);

import {
  resetPRInfoCacheForTests,
  getCachedPR,
  getLastKnownPR,
  getPRInfoCached,
  invalidatePRInfo,
  prInfoCacheSize,
  schedulePRLookup,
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
    core.lookupPRForBranch.mockReset();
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
      vi.advanceTimersByTime(60_001); // expired: the next call revalidates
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
      vi.advanceTimersByTime(60_001);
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
      vi.advanceTimersByTime(60_001);
      expect(getCachedPR('/repo', 'feat')).toBeUndefined(); // needs a revalidation
      expect(getLastKnownPR('/repo', 'feat')).toEqual(PR); // but can still be shown
      vi.advanceTimersByTime(10 * 60_000);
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
      vi.advanceTimersByTime(10 * 60_000);
      await getPRInfoCached('/repo', 'new');
      expect(prInfoCacheSize()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
