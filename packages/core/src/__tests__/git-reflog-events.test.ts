// Reflog parsing always uses the CLI path.
process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, beforeEach, describe, expect, it, mock, setDefaultTimeout } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

// Count the `git patch-id` runs: one per computation of the commit pairs.
const patchIdRuns = { count: 0 };
// Lower the output cap of the `git show` that reads the patches, or make it fail.
const patchRead: { maxOutputBytes?: number; fails?: boolean } = {};
const actual = { ...(await import('../git/process.js')) };
mock.module('../git/process.js', () => {
  return {
    ...actual,
    execute: (...args: Parameters<typeof actual.execute>) => {
      if (args[0] === 'git' && args[1][0] === 'patch-id') patchIdRuns.count += 1;
      return actual.execute(...args);
    },
    gitRead: (...[args, options]: Parameters<typeof actual.gitRead>) => {
      if (args[0] !== 'show') return actual.gitRead(args, options);
      if (patchRead.fails) return Promise.reject(new Error('git show failed'));
      const maxOutputBytes = patchRead.maxOutputBytes ?? options?.maxOutputBytes;
      return actual.gitRead(args, { ...options, maxOutputBytes });
    },
  };
});

import { getRebaseReflogEvents } from '../git/index.js';
import { executeSync } from '../git/process.js';
import { clearRebasePairsCache } from '../git/rebase-pairs-cache.js';

// Each test builds a real repository with dozens of git processes, which a
// loaded Windows (the suites run four at a time) slows well past 20 s.
setDefaultTimeout(120_000);

const TMP = resolve(tmpdir(), 'core-reflog-events-' + Date.now());

function git(repo: string, args: string[], env?: Record<string, string>) {
  executeSync('git', args, { cwd: repo, env: env && { ...process.env, ...env } });
}

function commitFile(repo: string, file: string, content: string, message: string) {
  writeFileSync(resolve(repo, file), content);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', message]);
}

function initRebasedRepo({
  subjects = ['feature one', 'feature two'],
  contents = ['one', 'two'],
}: { subjects?: [string, string]; contents?: [string, string] } = {}): {
  repo: string;
  originalOne: string;
  originalTwo: string;
  rebasedOne: string;
  rebasedTwo: string;
} {
  const repo = resolve(TMP, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@test.com']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['branch', '-M', 'main']);
  commitFile(repo, 'base.txt', 'base', 'base');

  git(repo, ['checkout', '-b', 'feature']);
  commitFile(repo, 'feature-one.txt', contents[0], subjects[0]);
  const originalOne = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();
  commitFile(repo, 'feature-two.txt', contents[1], subjects[1]);
  const originalTwo = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();
  git(repo, ['branch', 'feature-before-rebase']);

  git(repo, ['checkout', 'main']);
  commitFile(repo, 'main.txt', 'main', 'main work');

  git(repo, ['checkout', 'feature']);
  git(repo, ['rebase', 'main']);
  const rebasedTwo = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();
  const rebasedOne = executeSync('git', ['rev-parse', 'HEAD~1'], { cwd: repo }).stdout.trim();
  return { repo, originalOne, originalTwo, rebasedOne, rebasedTwo };
}

describe('getRebaseReflogEvents', () => {
  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
    clearRebasePairsCache();
    patchIdRuns.count = 0;
    patchRead.maxOutputBytes = undefined;
    patchRead.fails = false;
  });

  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('groups rebase reflog steps into a completed event', async () => {
    const { repo, originalOne, originalTwo, rebasedOne, rebasedTwo } = initRebasedRepo();

    const result = await getRebaseReflogEvents(repo);
    expect(result.isOk()).toBe(true);
    const event = result._unsafeUnwrap()[0];

    expect(event).toMatchObject({
      kind: 'rebase',
      branch: 'feature',
      onto: 'main',
      completed: true,
    });
    expect(event.startedAt).toBeTruthy();
    expect(event.finishedAt).toBeTruthy();
    expect(event.startHash).toBeTruthy();
    expect(event.finishHash).toBeTruthy();
    expect(event.steps.map((step) => step.action)).toEqual(
      expect.arrayContaining(['start', 'pick', 'finish']),
    );
    expect(event.steps.map((step) => step.message)).toEqual(
      expect.arrayContaining(['feature one', 'feature two']),
    );
    expect(event.commitHashes).toHaveLength(2);
    expect(event.commitPairs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          originalHash: originalOne,
          rebasedHash: rebasedOne,
          subject: 'feature one',
        }),
        expect.objectContaining({
          originalHash: originalTwo,
          rebasedHash: rebasedTwo,
          subject: 'feature two',
        }),
      ]),
    );
  });

  it('reuses the commit pairs until a new rebase reaches the reflog', async () => {
    const { repo, originalOne, rebasedOne } = initRebasedRepo();

    const first = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(patchIdRuns.count).toBe(1);

    // A plain commit adds a reflog entry but no rebase step, so the pairs come
    // from the cache.
    commitFile(repo, 'later.txt', 'later', 'later work');
    const second = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(patchIdRuns.count).toBe(1);
    expect(second[0].commitPairs).toEqual(first[0].commitPairs);
    expect(second[0].commitPairs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ originalHash: originalOne, rebasedHash: rebasedOne }),
      ]),
    );

    // A new rebase changes the events, so the pairs are computed again.
    git(repo, ['checkout', 'main']);
    commitFile(repo, 'main-two.txt', 'main two', 'more main work');
    git(repo, ['checkout', 'feature']);
    git(repo, ['rebase', 'main']);
    const third = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(patchIdRuns.count).toBe(2);
    expect(third).toHaveLength(2);
    expect(third[0].commitPairs.length).toBeGreaterThan(0);
  });

  it('shares one computation between concurrent requests', async () => {
    const { repo } = initRebasedRepo();

    const [a, b] = await Promise.all([getRebaseReflogEvents(repo), getRebaseReflogEvents(repo)]);
    expect(patchIdRuns.count).toBe(1);
    expect(a._unsafeUnwrap()[0].commitPairs).toEqual(b._unsafeUnwrap()[0].commitPairs);
  });

  it('answers the same from every checkout, with the rebases of all of them', async () => {
    const { repo, originalOne, originalTwo } = initRebasedRepo();
    // A linked worktree, inside TMP, rebases its own branch too.
    const linked = resolve(TMP, 'linked');
    git(repo, ['worktree', 'add', '-b', 'side', linked, 'feature-before-rebase']);
    commitFile(linked, 'side.txt', 'side', 'side work');
    const sideWork = executeSync('git', ['rev-parse', 'HEAD'], { cwd: linked }).stdout.trim();
    // Later than the first rebase, or both would copy each commit to one hash.
    git(linked, ['rebase', 'main'], { GIT_COMMITTER_DATE: '2099-01-01T00:00:00Z' });

    const fromMain = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    const fromLinked = (await getRebaseReflogEvents(linked))._unsafeUnwrap();
    expect(fromLinked).toEqual(fromMain);
    expect(fromMain.map((event) => event.branch).sort()).toEqual(['feature', 'side']);
    // The checkouts share one computation of the pairs.
    expect(patchIdRuns.count).toBe(1);
    // Each rebase is paired with what its own branch had, not with the other's copies.
    const originals = (branch: string) =>
      fromMain
        .find((event) => event.branch === branch)
        ?.commitPairs.map((pair) => [pair.subject, pair.originalHash]);
    expect(originals('feature')).toEqual([
      ['feature one', originalOne],
      ['feature two', originalTwo],
    ]);
    expect(originals('side')).toEqual([
      ['feature one', originalOne],
      ['feature two', originalTwo],
      ['side work', sideWork],
    ]);
  });

  it('reads the rebases of a pull', async () => {
    const { repo } = initRebasedRepo();
    git(repo, ['checkout', 'feature-before-rebase']);
    // Ends in a later second than the first rebase: reflog dates are in seconds, and a tie
    // puts first the rebase that started first.
    git(repo, ['pull', '--rebase', '.', 'main'], { GIT_COMMITTER_DATE: '2099-01-01T00:00:00Z' });
    const events = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(events.map((event) => event.branch)).toEqual(['feature-before-rebase', 'feature']);
  });

  it('pairs by patch id when the patches together exceed the output cap', async () => {
    // One subject for both commits: only the patch ids tell them apart.
    const { repo, originalOne, originalTwo, rebasedOne, rebasedTwo } = initRebasedRepo({
      subjects: ['same subject', 'same subject'],
      contents: ['one'.repeat(700), 'two'.repeat(700)],
    });
    patchRead.maxOutputBytes = 3000;

    const [event] = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(event.commitPairs.map((pair) => [pair.originalHash, pair.rebasedHash])).toEqual([
      [originalOne, rebasedOne],
      [originalTwo, rebasedTwo],
    ]);
  });

  it('pairs a commit over the output cap by its subject, and keeps the pairs', async () => {
    const { repo, originalOne, originalTwo, rebasedOne, rebasedTwo } = initRebasedRepo({
      contents: ['one'.repeat(2000), 'two'],
    });
    patchRead.maxOutputBytes = 3000;

    const first = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(first[0].commitPairs.map((pair) => [pair.originalHash, pair.rebasedHash])).toEqual([
      [originalOne, rebasedOne],
      [originalTwo, rebasedTwo],
    ]);
    const runs = patchIdRuns.count;
    expect(runs).toBeGreaterThan(0);
    expect((await getRebaseReflogEvents(repo))._unsafeUnwrap()).toEqual(first);
    expect(patchIdRuns.count).toBe(runs);
  });

  it('answers without patch ids when git cannot read the patches, and tries again', async () => {
    const { repo } = initRebasedRepo();
    patchRead.fails = true;
    const [event] = (await getRebaseReflogEvents(repo))._unsafeUnwrap();
    expect(event.commitPairs.map((pair) => pair.subject)).toEqual(['feature one', 'feature two']);
    expect(patchIdRuns.count).toBe(0);

    patchRead.fails = false;
    await getRebaseReflogEvents(repo);
    expect(patchIdRuns.count).toBe(1);
  });
});
