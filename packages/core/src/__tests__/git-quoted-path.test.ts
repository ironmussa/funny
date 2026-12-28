// Pins the CLI path so the diff summary parses git's own (quoted) output.
process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { invalidateCheckout } from '../git/checkout-state.js';
import { getDiffSummary } from '../git/diff.js';
import { executeSync } from '../git/process.js';
import { unquoteGitPath } from '../git/quoted-path.js';

describe('unquoteGitPath', () => {
  test('returns a path git did not quote as is', () => {
    expect(unquoteGitPath('src/a.ts')).toBe('src/a.ts');
  });

  test('decodes octal escapes as UTF-8 bytes, not one char per byte', () => {
    expect(unquoteGitPath('"caf\\303\\251.txt"')).toBe('café.txt');
    // U+F05C: how a backslash in a file name is stored on some Windows filesystems.
    expect(unquoteGitPath('".funny\\357\\201\\234jobs\\357\\201\\234out"')).toBe('.funnyjobsout');
  });

  test('decodes C escapes', () => {
    expect(unquoteGitPath('"a\\"b\\\\c\\td"')).toBe('a"b\\c\td');
  });
});

const TMP = resolve(tmpdir(), 'core-git-quoted-path-' + Date.now());

function run(cwd: string, args: string[]): string {
  return executeSync('git', args, { cwd }).stdout.trim();
}

describe('getDiffSummary (CLI) with non-ASCII file names', () => {
  beforeEach(() => mkdirSync(TMP, { recursive: true }));
  afterEach(() => {
    invalidateCheckout();
    rmSync(TMP, { recursive: true, force: true });
  });

  test('lists untracked, staged and modified files by their real names', async () => {
    run(TMP, ['init', '-b', 'master']);
    run(TMP, ['config', 'user.email', 'test@test.com']);
    run(TMP, ['config', 'user.name', 'Test']);
    run(TMP, ['config', 'core.quotePath', 'true']);
    writeFileSync(resolve(TMP, 'tracked-é.txt'), 'a\n');
    run(TMP, ['add', '-A']);
    run(TMP, ['commit', '-m', 'init']);

    writeFileSync(resolve(TMP, 'tracked-é.txt'), 'a\nb\n');
    writeFileSync(resolve(TMP, 'staged-ñ.txt'), 'x\n');
    run(TMP, ['add', 'staged-ñ.txt']);
    writeFileSync(resolve(TMP, 'new-ü.txt'), 'y\n');

    const result = await getDiffSummary(TMP);
    if (result.isErr()) throw new Error(String(result.error));
    const paths = result.value.files.map((f) => f.path).sort();
    expect(paths).toEqual(['new-ü.txt', 'staged-ñ.txt', 'tracked-é.txt']);
  });
});
