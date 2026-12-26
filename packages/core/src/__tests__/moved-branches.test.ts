import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { movedBranches } from '../git/moved-branches.js';
import { executeSync } from '../git/process.js';
import { getGraphRefsFingerprint } from '../git/ref-fingerprint.js';

let repo: string;
const git = (...args: string[]) => executeSync('git', args, { cwd: repo });
const read = async () => (await getGraphRefsFingerprint(repo))._unsafeUnwrap();
const commit = ['commit', '-q', '--allow-empty', '-m', 'more'];

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'moved-branches-'));
  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 'test@test.com');
  git('config', 'user.name', 'Test');
  git(...commit);
  git('branch', 'a/first');
  git('tag', 'v1');
  writeFileSync(join(repo, 'a.txt'), 'a');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'a file');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** What moved while the git commands ran. */
async function movedBy(...commands: string[][]) {
  const before = await read();
  for (const args of commands) git(...args);
  return movedBranches(before, await read());
}

test.each<[string, string[][], string[]]>([
  ['a commit on the checked-out branch', [commit], ['master']],
  [
    'a new branch and a deleted one',
    [
      ['branch', 'new'],
      ['branch', '-D', 'a/first'],
    ],
    ['a/first', 'new'],
  ],
  ['a renamed branch', [['branch', '-m', 'a/first', 'b']], ['a/first', 'b']],
  ['a new tag', [['tag', 'v2']], []],
])('names the branches of %s', async (_name, commands, moved) => {
  expect(await movedBy(...commands)).toEqual({ branches: moved, worktrees: [] });
});

test.each<[string, string[][]]>([
  ['a remote-tracking ref moved', [['update-ref', 'refs/remotes/origin/master', 'HEAD']]],
  ['the checkout changed branch', [['checkout', '-q', 'a/first']]],
  ['the checkout left its branch', [['checkout', '-q', '--detach']]],
  // Some checkout's files changed with it; git does not say which.
  ['the stash moved', [['rm', '-q', 'a.txt'], ['stash']]],
  ['a tag was deleted', [['tag', '-d', 'v1']]],
])('names none when %s', async (_name, commands) => {
  expect(await movedBy(...commands)).toBeUndefined();
});

test('names none without an earlier read', async () => {
  expect(movedBranches(undefined, await read())).toBeUndefined();
});

test('names the worktrees whose branch moved or is another one', async () => {
  const [one, two] = ['tree one', 'two'].map((name) => join(repo, '.trees', name));
  git('worktree', 'add', '-q', '-b', 'one', one);
  git('worktree', 'add', '-q', '-b', 'two', two);
  expect(await movedBy(['-C', one, ...commit])).toEqual({
    branches: ['one'],
    worktrees: ['tree one'],
  });
  // At the same commit: no branch moved, but the worktree is on another one.
  expect(await movedBy(['-C', two, 'switch', '-q', 'a/first'])).toEqual({
    branches: [],
    worktrees: ['two'],
  });
});
