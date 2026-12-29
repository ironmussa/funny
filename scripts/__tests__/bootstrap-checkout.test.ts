import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '../bootstrap-checkout.sh');
let root: string;

const run = (cmd: string[], cwd: string, env: Record<string, string> = {}) =>
  Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...env } });

const bootstrap = (repo: string, dir: string) =>
  run(['sh', SCRIPT, join(root, 'built')], root, {
    FUNNY_CHECKOUT_REPO: repo,
    FUNNY_CHECKOUT_DIR: dir,
    NODE_ENV: 'production',
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'funny-bootstrap-'));
  const native = join(root, 'built/packages/native-git');
  mkdirSync(native, { recursive: true });
  writeFileSync(join(native, 'native-git.test.node'), 'built');
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'packages/native-git'), { recursive: true });
  writeFileSync(join(repo, 'packages/native-git/index.js'), '');
  writeFileSync(join(repo, 'package.json'), '{"name":"x","private":true}');
  run(['git', 'init', '-q'], repo);
  run(['git', 'add', '.'], repo);
  run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one'], repo);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('clones the repository with the built native module', () => {
  const dir = join(root, 'home/funny');
  expect(bootstrap(join(root, 'repo'), dir).exitCode).toBe(0);
  expect(existsSync(join(dir, '.git'))).toBe(true);
  expect(readFileSync(join(dir, 'packages/native-git/native-git.test.node'), 'utf8')).toBe('built');
  expect(existsSync(`${dir}.partial`)).toBe(false);
});

test('an existing folder is never touched', () => {
  const dir = join(root, 'mine');
  mkdirSync(dir);
  writeFileSync(join(dir, 'work.txt'), 'uncommitted');
  expect(bootstrap(join(root, 'repo'), dir).exitCode).toBe(0);
  expect(readFileSync(join(dir, 'work.txt'), 'utf8')).toBe('uncommitted');
  expect(existsSync(join(dir, '.git'))).toBe(false);
});

test('a clone that fails leaves no folder, so the next start tries again', () => {
  const dir = join(root, 'home/funny');
  expect(bootstrap(join(root, 'missing'), dir).exitCode).not.toBe(0);
  expect(existsSync(dir)).toBe(false);
  expect(bootstrap(join(root, 'repo'), dir).exitCode).toBe(0);
});
