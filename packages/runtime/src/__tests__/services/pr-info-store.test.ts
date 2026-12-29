/**
 * Pull request answers across a restart of the runner (#849): the memory is
 * cleared, the file is kept.
 */
import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BranchPRInfo } from '@funny/core/git';
import { processError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const lookups = {
  lookupPRForBranch: vi.fn(),
  lookupPRsForBranches: vi.fn(),
  listRepoPRs: vi.fn(),
};
mock.module('../../services/pr-lookup-source.js', () => lookups);

import { log } from '../../lib/logger.js';
import {
  getCachedPR,
  getLastKnownPR,
  getListedPR,
  getPRInfoCached,
  getRememberedPR,
  invalidatePRInfo,
  resetPRInfoCacheForTests,
  schedulePRLookup,
  schedulePRLookups,
  setPRBatchWindowForTests,
} from '../../services/pr-info-cache.js';
import { openPRInfoStore, PRInfoStore, setPRInfoStore } from '../../services/pr-info-store.js';

const pr = (prState: BranchPRInfo['prState']): BranchPRInfo => ({
  prNumber: 7,
  prUrl: 'https://github.com/o/r/pull/7',
  prState,
  headSha: 'abc',
  baseBranch: 'main',
});
const MINUTE = 60_000;

let root = '';
let path = '';
let store: PRInfoStore;

/** Another process of the runner on the same file. */
function restart(): void {
  store.close();
  resetPRInfoCacheForTests();
  setPRBatchWindowForTests(null);
  store = openPRInfoStore(path);
  setPRInfoStore(store);
}

async function answered(branch: string, answer: BranchPRInfo | null): Promise<void> {
  lookups.lookupPRForBranch.mockReturnValueOnce(okAsync(answer));
  await getPRInfoCached('/repo', branch);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'funny-pr-info-'));
  path = join(root, 'data', 'pr-info.db');
  for (const lookup of Object.values(lookups)) lookup.mockReset();
  resetPRInfoCacheForTests();
  setPRBatchWindowForTests(null);
  store = openPRInfoStore(path);
  setPRInfoStore(store);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  store.close();
  resetPRInfoCacheForTests();
  rmSync(root, { recursive: true, force: true });
});

describe('after a restart', () => {
  test.each([['MERGED'], ['OPEN'], ['CLOSED'], [null]] as const)(
    'a stored answer (%s) is known but not fresh, and is asked about once',
    async (state) => {
      const answer = state && pr(state);
      await answered('feat', answer);
      restart();
      lookups.lookupPRForBranch.mockClear();

      expect(getLastKnownPR('/repo', 'feat')).toEqual(answer);
      expect(getCachedPR('/repo', 'feat')).toBeUndefined();
      expect(getListedPR('/repo', 'feat')).toBeUndefined();

      lookups.lookupPRForBranch.mockReturnValue(okAsync(answer));
      await schedulePRLookup({ projectPath: '/repo', branch: 'feat' });
      await schedulePRLookup({ projectPath: '/repo', branch: 'feat' });
      expect(lookups.lookupPRForBranch).toHaveBeenCalledTimes(1);
      expect(getCachedPR('/repo', 'feat')).toEqual(answer);
    },
  );

  test('an old answer is remembered, and only a merged one is still shown', async () => {
    vi.useFakeTimers();
    await answered('merged', pr('MERGED'));
    await answered('open', pr('OPEN'));
    await answered('none', null);
    vi.advanceTimersByTime(3 * 24 * 60 * MINUTE);
    restart();

    expect(getLastKnownPR('/repo', 'merged')).toEqual(pr('MERGED'));
    expect(getLastKnownPR('/repo', 'open')).toBeUndefined();
    expect(getLastKnownPR('/repo', 'none')).toBeUndefined();
    expect(getRememberedPR('/repo', 'open')).toEqual(pr('OPEN'));
    expect(getRememberedPR('/repo', 'none')).toBeNull();
    expect(getRememberedPR('/repo', 'never')).toBeUndefined();
  });

  test('who needs the real answer never gets a stored one, a failed lookup included', async () => {
    await answered('feat', pr('MERGED'));
    restart();
    lookups.lookupPRForBranch.mockReturnValue(errAsync(processError('gh failed', 1, 'offline')));
    expect(await getPRInfoCached('/repo', 'feat')).toBeNull(); // the lookup fails
    expect(await getPRInfoCached('/repo', 'feat')).toBeNull(); // it is not repeated yet
    expect(getLastKnownPR('/repo', 'feat')).toEqual(pr('MERGED'));
  });

  test('an invalidated branch does not come back, in any project', async () => {
    await answered('feat', null);
    lookups.lookupPRForBranch.mockReturnValueOnce(okAsync(null));
    await getPRInfoCached('/other', 'feat');
    await answered('kept', null);
    restart(); // the branch is only in the store when it is invalidated
    invalidatePRInfo('feat');
    restart();
    expect(getRememberedPR('/repo', 'feat')).toBeUndefined();
    expect(getRememberedPR('/other', 'feat')).toBeUndefined();
    expect(getRememberedPR('/repo', 'kept')).toBeNull();
  });

  test('a lookup or a listing from before an invalidation stores nothing', async () => {
    const single = Promise.withResolvers<BranchPRInfo | null>();
    const listing = Promise.withResolvers<{ prFor: () => null; complete: boolean }>();
    lookups.lookupPRForBranch.mockReturnValueOnce(ResultAsync.fromSafePromise(single.promise));
    lookups.listRepoPRs.mockReturnValueOnce(ResultAsync.fromSafePromise(listing.promise));
    const told = vi.fn();
    const done = [
      schedulePRLookup({ projectPath: '/repo', branch: 'feat', onUpdate: told }),
      schedulePRLookups({
        projectPath: '/repo',
        branches: Array.from({ length: 100 }, (_, i) => `b${i}`),
        onUpdate: told,
      }),
    ];
    invalidatePRInfo('feat');
    single.resolve(null);
    listing.resolve({ prFor: () => null, complete: true });
    await Promise.all(done);
    expect(told).not.toHaveBeenCalled(); // it would clear the badge of a new pull request
    restart();
    expect(getRememberedPR('/repo', 'feat')).toBeUndefined();
    expect(getRememberedPR('/repo', 'b1')).toBeUndefined();
  });

  test('the answers of a repository listing are kept too', async () => {
    lookups.listRepoPRs.mockReturnValueOnce(
      okAsync({ prFor: (b: string) => (b === 'b0' ? pr('MERGED') : null), complete: true }),
    );
    await schedulePRLookups({
      projectPath: '/repo',
      branches: Array.from({ length: 100 }, (_, i) => `b${i}`),
    });
    restart();
    expect(getRememberedPR('/repo', 'b0')).toEqual(pr('MERGED'));
    expect(getRememberedPR('/repo', 'b99')).toBeNull();
  });
});

describe('the file', () => {
  const keyOf = (n: number) => `/repo::b${n}`;

  test.if(process.platform !== 'win32')('is the owner’s alone', async () => {
    await answered('feat', null);
    const dir = join(root, 'data');
    const modes = readdirSync(dir).map((name) => statSync(join(dir, name)).mode & 0o777);
    expect(modes.length).toBeGreaterThan(0);
    expect(new Set(modes)).toEqual(new Set([0o600]));
  });

  test('keeps the newest answers up to its limit', () => {
    store.close();
    store = openPRInfoStore(path, 3);
    for (let n = 0; n < 5; n++) store.put([[keyOf(n), null]]);
    store.put([[keyOf(2), pr('OPEN')]]); // answered again: now the newest
    store.put([[keyOf(5), null]]);
    const kept = [keyOf(2), keyOf(4), keyOf(5)];
    expect([...store.keys()].sort()).toEqual(kept);
    store.close();
    store = openPRInfoStore(path, 3);
    expect([...store.keys()].sort()).toEqual(kept);
    store.close();
    store = openPRInfoStore(path, 1); // a smaller limit applies to what is there
    expect([...store.keys()]).toEqual([keyOf(5)]);
  });

  test('a row that is not a valid answer is left out', () => {
    store.put([
      [keyOf(1), pr('OPEN')],
      [keyOf(2), null],
    ]);
    store.close();
    const db = new Database(path);
    const bad = JSON.stringify({ ...pr('OPEN'), prUrl: 'javascript:alert(1)' });
    db.query('UPDATE pr_answers SET answer = ? WHERE key = ?').run(bad, keyOf(1));
    db.close();
    store = openPRInfoStore(path);
    expect(store.get(keyOf(1))).toBeUndefined();
    expect(store.get(keyOf(2))?.data).toBeNull();
  });

  test('a corrupt one is reported and replaced: empty, and it keeps answers again', async () => {
    const warn = vi.spyOn(log, 'warn');
    store.close();
    for (const suffix of ['-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
    writeFileSync(path, 'not a database '.repeat(1000));
    restart();
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ namespace: 'pr-info-store' }),
    );
    expect([...store.keys()]).toEqual([]);
    await answered('feat', pr('MERGED'));
    restart();
    expect(getRememberedPR('/repo', 'feat')).toEqual(pr('MERGED'));
  });

  test('one that cannot be opened or written leaves the answers in memory', async () => {
    const warn = vi.spyOn(log, 'warn');
    store.close();
    writeFileSync(join(root, 'file'), '');
    const nowhere = openPRInfoStore(join(root, 'file', 'pr-info.db'));
    setPRInfoStore(nowhere);
    await answered('feat', pr('OPEN'));
    expect(getCachedPR('/repo', 'feat')).toEqual(pr('OPEN'));
    expect(warn).toHaveBeenCalledTimes(1);

    store = openPRInfoStore(path);
    setPRInfoStore(store);
    const db = new Database(path);
    db.exec('DROP TABLE pr_answers');
    db.close();
    await answered('late', pr('OPEN'));
    await answered('later', null);
    invalidatePRInfo('late');
    expect(getCachedPR('/repo', 'later')).toBeNull();
    expect(getCachedPR('/repo', 'late')).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2); // once, not at every write
  });
});
