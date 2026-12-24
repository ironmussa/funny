// The git watcher relies on these fingerprints to refresh only the threads
// whose git state moved. Requires @funny/native-git; skipped when it is not
// built (CI builds it for the parity tests).

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit } from '../git/native.js';
import { executeSync } from '../git/process.js';
import {
  baseBranchRefs,
  getGraphRefsFingerprint,
  getRefFingerprint,
} from '../git/ref-fingerprint.js';

const nativeAvailable = getNativeGit() !== null;
const TMP = resolve(tmpdir(), 'core-ref-fingerprint-' + Date.now());
const MAIN = resolve(TMP, 'repo');
const WA = resolve(TMP, 'wa');
const WB = resolve(TMP, 'wb');

function git(cwd: string, ...args: string[]): void {
  executeSync('git', args, { cwd });
}

async function fingerprint(cwd: string): Promise<string> {
  const result = await getRefFingerprint(cwd, baseBranchRefs('master'));
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

test('baseBranchRefs maps a base branch to its local and origin refs', () => {
  expect(baseBranchRefs('master')).toEqual(['refs/heads/master', 'refs/remotes/origin/master']);
  expect(baseBranchRefs('origin/dev')).toEqual(['refs/heads/dev', 'refs/remotes/origin/dev']);
  expect(baseBranchRefs(null)).toEqual([]);
});

describe.skipIf(!nativeAvailable)('getRefFingerprint', () => {
  beforeAll(() => {
    mkdirSync(MAIN, { recursive: true });
    git(MAIN, 'init', '-b', 'master');
    git(MAIN, 'config', 'user.email', 'test@test.com');
    git(MAIN, 'config', 'user.name', 'Test');
    writeFileSync(resolve(MAIN, 'a.txt'), 'a\n');
    git(MAIN, 'add', '-A');
    git(MAIN, 'commit', '-m', 'init');
    git(MAIN, 'worktree', 'add', '-b', 'a', WA);
    git(MAIN, 'worktree', 'add', '-b', 'b', WB);
  });

  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  test('is stable when nothing changed', async () => {
    expect(await fingerprint(WA)).toBe(await fingerprint(WA));
  });

  test('a commit in one worktree changes only that worktree', async () => {
    const a0 = await fingerprint(WA);
    const b0 = await fingerprint(WB);
    git(WA, 'commit', '--allow-empty', '-m', 'on a');
    expect(await fingerprint(WA)).not.toBe(a0);
    expect(await fingerprint(WB)).toBe(b0);
  });

  test('moving the base branch changes every worktree based on it', async () => {
    const a0 = await fingerprint(WA);
    const b0 = await fingerprint(WB);
    git(MAIN, 'commit', '--allow-empty', '-m', 'on master');
    expect(await fingerprint(WA)).not.toBe(a0);
    expect(await fingerprint(WB)).not.toBe(b0);
  });

  test('creating the remote branch changes the fingerprint', async () => {
    const b0 = await fingerprint(WB);
    git(MAIN, 'update-ref', 'refs/remotes/origin/b', 'HEAD');
    expect(await fingerprint(WB)).not.toBe(b0);
  });

  test('staging changes the fingerprint', async () => {
    const a0 = await fingerprint(WA);
    writeFileSync(resolve(WA, 'new.txt'), 'new\n');
    git(WA, 'add', 'new.txt');
    expect(await fingerprint(WA)).not.toBe(a0);
  });
});

// Needs no native module: it reads the refs with git.
describe('getGraphRefsFingerprint', () => {
  const REPO = resolve(tmpdir(), 'core-graph-refs-' + Date.now());
  const graphRefs = async () => (await getGraphRefsFingerprint(REPO))._unsafeUnwrap();

  beforeAll(() => {
    mkdirSync(REPO, { recursive: true });
    git(REPO, 'init', '-b', 'master');
    git(REPO, 'config', 'user.email', 'test@test.com');
    git(REPO, 'config', 'user.name', 'Test');
    git(REPO, 'commit', '--allow-empty', '-m', 'init');
  });
  afterAll(() => rmSync(REPO, { recursive: true, force: true }));

  test.each([
    ['a branch that is not checked out', ['branch', 'other']],
    ['a tag', ['tag', 'v1']],
    ['a remote-tracking branch', ['update-ref', 'refs/remotes/origin/master', 'HEAD']],
    ['a checkout at the same commit', ['checkout', '-q', 'other']],
    ['an amend', ['commit', '--amend', '--allow-empty', '-m', 'again']],
    ['a detached HEAD', ['checkout', '-q', '--detach', 'master']],
  ])('changes with %s', async (_name, args) => {
    const before = await graphRefs();
    git(REPO, ...args);
    expect(await graphRefs()).not.toBe(before);
  });

  test("does not change with funny's own refs or a staged file", async () => {
    const before = await graphRefs();
    git(REPO, 'update-ref', 'refs/funny/undo/x', 'HEAD');
    writeFileSync(resolve(REPO, 'a.txt'), 'a');
    git(REPO, 'add', 'a.txt');
    expect(await graphRefs()).toBe(before);
  });
});
