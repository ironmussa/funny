// isAncestor: the native (gitoxide) answer must be git's. Each case runs with
// the native module and with FUNNY_DISABLE_NATIVE_GIT=1 and compares both with
// what `git merge-base --is-ancestor` says. Skipped when the native module is
// not built, so it never passes as a CLI-only run.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { isAncestor } from '../git/ancestry.js';
import { getNativeGit } from '../git/native.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-git-ancestry-' + Date.now());
const repo = resolve(TMP, 'repo');

function git(...args: string[]): string {
  return executeSync('git', args, { cwd: repo }).stdout.trim();
}

function commit(file: string, message: string): string {
  writeFileSync(resolve(repo, file), message);
  git('add', '-A');
  git('commit', '-m', message);
  return git('rev-parse', 'HEAD');
}

async function bothPaths(ancestor: string, descendant: string) {
  const native = await isAncestor(repo, ancestor, descendant);
  process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
  try {
    const cli = await isAncestor(repo, ancestor, descendant);
    return { native, cli };
  } finally {
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  }
}

const nativeAvailable = getNativeGit()?.isAncestor !== undefined;

let first = '';
let second = '';
let side = '';

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  git('init', '-b', 'master');
  git('config', 'user.email', 'test@test.com');
  git('config', 'user.name', 'Test');
  first = commit('a.txt', 'first');
  second = commit('b.txt', 'second');
  git('tag', '-a', 'v1', '-m', 'annotated', first);
  git('checkout', '-b', 'side', first);
  side = commit('c.txt', 'side');
  git('checkout', '--orphan', 'unrelated');
  commit('d.txt', 'unrelated');
  git('checkout', 'master');
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe.skipIf(!nativeAvailable)('isAncestor', () => {
  const cases: Array<[string, () => [string, string], boolean]> = [
    ['parent of a commit', () => [first, second], true],
    ['a commit of itself', () => [second, second], true],
    ['a child of its parent', () => [second, first], false],
    ['commits on diverged branches', () => [second, side], false],
    ['an annotated tag, peeled to its commit', () => ['v1', 'master'], true],
    ['branch names and HEAD', () => ['side', 'HEAD'], false],
    ['unrelated histories', () => ['unrelated', 'master'], false],
  ];

  for (const [name, revs, expected] of cases) {
    test(`${name}: ${expected}`, async () => {
      const [ancestor, descendant] = revs();
      const { native, cli } = await bothPaths(ancestor, descendant);
      expect(native._unsafeUnwrap()).toBe(expected);
      expect(cli._unsafeUnwrap()).toBe(expected);
    });
  }

  test('a revision that does not exist is an error on both paths', async () => {
    const { native, cli } = await bothPaths('no-such-branch', 'master');
    expect(native.isErr()).toBe(true);
    expect(cli.isErr()).toBe(true);
  });

  test('a revision that reads as an option is refused without running git', async () => {
    const result = await isAncestor(repo, '--output=/tmp/x', 'master');
    expect(result._unsafeUnwrapErr().type).toBe('BAD_REQUEST');
  });

  test('the native module answers by itself', async () => {
    expect(await getNativeGit()!.isAncestor!(repo, first, second)).toBe(true);
  });
});
