import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { instaboxKey } from '../lib/instabox-key';
import { remoteSuites } from '../remote-suites';
import { discoverPackages } from '../run-tests';
import { testSuiteEnv } from '../test-env';

let main: string;
let worktree: string;

function git(...args: string[]) {
  const identity = [
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@localhost',
    '-c',
    'commit.gpgsign=false',
  ];
  const env = testSuiteEnv(process.env);
  if (!Bun.spawnSync(['git', ...identity, ...args], { cwd: main, env }).success)
    throw new Error(`git ${args.join(' ')} failed`);
}

beforeEach(() => {
  main = mkdtempSync(join(tmpdir(), 'remote-suites-'));
  worktree = `${main}-worktree`;
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('worktree', 'add', '-q', '--detach', worktree);
});
afterEach(() => {
  for (const dir of [worktree, main]) rmSync(dir, { recursive: true, force: true });
});

test('the key is the variable, else the one in the main checkout, also from a worktree', () => {
  expect(instaboxKey(worktree, {})).toBeNull();
  writeFileSync(join(main, '.env.instabox.local'), "# InstaBox\nexport INSTABOX_API_KEY='abc'\n");
  expect(instaboxKey(main, {})).toBe('abc');
  expect(instaboxKey(worktree, {})).toBe('abc');
  expect(instaboxKey(worktree, { INSTABOX_API_KEY: 'mine' })).toBe('mine');
});

test('nothing is remote without a key, or when it is turned off', () => {
  expect(remoteSuites(worktree, {})).toBeUndefined();
  expect(
    remoteSuites(worktree, { INSTABOX_API_KEY: 'k', FUNNY_TEST_REMOTE: 'off' }),
  ).toBeUndefined();
});

test('only a heavy suite that runs whole is remote', () => {
  const remote = remoteSuites(worktree, { INSTABOX_API_KEY: 'k' })!;
  const packages = discoverPackages();
  const at = (dir: string) => packages.find((pkg) => pkg.dir === dir)!;
  expect(remote({ pkg: at('packages/server') })?.at(-1)).toBe('bun run --cwd packages/server test');
  expect(remote({ pkg: at('packages/server'), filter: "it's" })?.at(-1)).toBe(
    "bun run --cwd packages/server test -t 'it'\\''s'",
  );
  expect(remote({ pkg: at('packages/server'), testFiles: ['./a.test.ts'] })).toBeNull();
  expect(remote({ pkg: at('packages/workflows') })).toBeNull();
});
