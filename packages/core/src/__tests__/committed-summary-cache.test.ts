// The committed summaries the bulk git status reuses: computed again when a
// commit they are counted from moved, and only then. Real repositories, with
// the native module when it is built and with the git CLI.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { internal } from '@funny/shared/errors';
import { errAsync } from 'neverthrow';

import { reuseCommittedSummaries, type BranchPair } from '../git/committed-summary-cache.js';
import { executeSync } from '../git/process.js';
import { getCommittedBranchSummary, type GitStatusSummary } from '../git/status.js';

const PAIRS: BranchPair[] = [
  { baseBranch: 'master', branch: 'one' },
  { baseBranch: 'master', branch: 'two' },
  { baseBranch: 'two', branch: 'three' },
];

let repo: string;
let commits = 0;

const git = (...args: string[]) => executeSync('git', args, { cwd: repo }).stdout.trim();

/** A commit with one more line, made on `branch` and left there. */
function commitOn(branch: string): void {
  git('checkout', '-q', branch);
  writeFileSync(join(repo, `file-${++commits}.txt`), 'line\n');
  git('add', '-A');
  git('commit', '-q', '-m', `commit ${commits}`);
  git('checkout', '-q', '--detach');
}

/** One request: its summaries by branch, and the branches it computed. */
async function request(pairs = PAIRS, cwd = repo) {
  const computed: string[] = [];
  const results = await reuseCommittedSummaries(cwd, pairs, (pair, onPartial) => {
    computed.push(pair.branch);
    return getCommittedBranchSummary(cwd, pair.baseBranch, pair.branch, { onPartial });
  });
  const summaries: Record<string, GitStatusSummary> = {};
  results.forEach((result, i) => (summaries[pairs[i].branch] = result._unsafeUnwrap()));
  return { computed: computed.sort(), summaries };
}

describe.each([
  ['native', true],
  ['git CLI', false],
])('reuseCommittedSummaries (%s)', (_name, native) => {
  beforeEach(() => {
    if (!native) process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
    repo = mkdtempSync(join(tmpdir(), 'committed-summaries-'));
    git('init', '-q', '-b', 'master');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    for (const branch of ['one', 'two', 'three']) git('branch', branch);
    git('remote', 'add', 'origin', repo);
  });
  afterEach(() => {
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
    rmSync(repo, { recursive: true, force: true });
  });

  /** What `git push -u` leaves: the remote-tracking ref and the upstream. */
  function pushed(branch: string): void {
    git('update-ref', `refs/remotes/origin/${branch}`, branch);
    git('branch', '-q', `--set-upstream-to=origin/${branch}`, branch);
  }

  test('two requests at once compute a pair once', async () => {
    const [first, second] = await Promise.all([request(), request()]);
    expect([...first.computed, ...second.computed].sort()).toEqual(['one', 'three', 'two']);
    expect(second.summaries).toEqual(first.summaries);
    expect((await request()).computed).toEqual([]);
  });

  test('nothing is computed again while nothing moved', async () => {
    const first = await request();
    expect(first.computed).toEqual(['one', 'three', 'two']);
    expect(await request()).toEqual({ computed: [], summaries: first.summaries });
  });

  test('a commit on a branch computes it and the pairs based on it', async () => {
    await request();
    commitOn('two');
    const after = await request();
    expect(after.computed).toEqual(['three', 'two']);
    expect(after.summaries.two).toMatchObject({ unpushedCommitCount: 1, linesAdded: 1 });
  });

  test('a commit on the base is seen', async () => {
    commitOn('one');
    expect((await request()).summaries.one.isMergedIntoBase).toBe(false);
    git('update-ref', 'refs/heads/master', 'one');
    const after = await request();
    expect(after.computed).toEqual(['one', 'two']);
    expect(after.summaries.one).toMatchObject({ unpushedCommitCount: 0, isMergedIntoBase: true });
  });

  test('a push is seen, on the pushed branch and on another whose commits it carried', async () => {
    commitOn('one');
    pushed('one');
    git('update-ref', 'refs/heads/two', 'one');
    pushed('two');
    commitOn('one');
    git('update-ref', 'refs/heads/two', 'one');
    const before = await request();
    expect(before.summaries.one.unpushedCommitCount).toBe(1);
    expect(before.summaries.two.unpushedCommitCount).toBe(1);

    git('update-ref', 'refs/remotes/origin/one', 'one');
    const after = await request();
    // Never pushed, so no remote-tracking ref counts for it.
    expect(after.computed).not.toContain('three');
    expect(after.summaries.one.unpushedCommitCount).toBe(0);
    expect(after.summaries.two.unpushedCommitCount).toBe(0);
  });

  test('a first push and a fetch are seen', async () => {
    expect((await request()).summaries.one.hasRemoteBranch).toBe(false);
    pushed('one');
    expect((await request()).summaries.one.hasRemoteBranch).toBe(true);
    commitOn('two');
    git('update-ref', 'refs/remotes/origin/one', 'two');
    expect((await request()).summaries.one.unpulledCommitCount).toBe(1);
  });

  test('a branch deleted and created again on another commit is seen', async () => {
    commitOn('one');
    expect((await request()).summaries.one.linesAdded).toBe(1);
    git('branch', '-q', '-D', 'one');
    git('branch', 'one', 'master');
    expect((await request()).summaries.one).toMatchObject({ linesAdded: 0 });
  });

  test('the summary of a branch that is gone is not kept, so its return is seen', async () => {
    commitOn('one');
    const before = await request();
    const tip = git('rev-parse', 'one');
    git('branch', '-q', '-D', 'one');
    expect((await request()).computed).toEqual(['one']);
    expect((await request()).computed).toEqual(['one']);
    git('branch', 'one', tip);
    expect((await request()).summaries.one).toEqual(before.summaries.one);
  });

  test('two repositories with the same branches and commits do not share', async () => {
    await request();
    const copy = mkdtempSync(join(tmpdir(), 'committed-summaries-copy-'));
    try {
      executeSync('git', ['clone', '-q', '--mirror', repo, join(copy, '.git')]);
      expect((await request(PAIRS, copy)).computed).toEqual(['one', 'three', 'two']);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  test('a failed or partial computation is not kept', async () => {
    const [pair] = PAIRS;
    await reuseCommittedSummaries(repo, [pair], () => errAsync(internal('git died')));
    await reuseCommittedSummaries(repo, [pair], (_pair, onPartial) => {
      onPartial();
      return getCommittedBranchSummary(repo, pair.baseBranch, pair.branch);
    });
    expect((await request([pair])).computed).toEqual(['one']);
    expect((await request([pair])).computed).toEqual([]);
  });

  test('refs that cannot be read are reported, and every pair is computed', async () => {
    const [pair] = PAIRS;
    await request([pair]);
    const packed = join(repo, '.git', 'packed-refs');
    const unread: string[] = [];
    writeFileSync(packed, 'not a ref list\n');
    let computed = 0;
    await reuseCommittedSummaries(
      repo,
      [pair],
      () => {
        computed += 1;
        return errAsync(internal('git died'));
      },
      (error) => unread.push(error.message),
    );
    expect(computed).toBe(1);
    expect(unread).toEqual([expect.stringContaining('packed-refs')]);
    rmSync(packed);
    expect((await request([pair])).computed).toEqual([]);
  });

  test('a summary computed while its branch moved is not kept for the old commit', async () => {
    const [pair] = PAIRS;
    const old = git('rev-parse', 'one');
    await reuseCommittedSummaries(repo, [pair], (_pair, onPartial) => {
      commitOn('one');
      return getCommittedBranchSummary(repo, pair.baseBranch, pair.branch, { onPartial });
    });
    git('update-ref', 'refs/heads/one', old);
    expect((await request([pair])).summaries.one.linesAdded).toBe(0);
  });
});
