import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { commit } from '../git/commit.js';
import { gitWrite } from '../git/process.js';

describe.skipIf(process.platform === 'win32')('the hooks of a commit', () => {
  let repo: string;
  const git = (...args: string[]) => gitWrite(args, { cwd: repo });
  const hook = (dir: string, name: string, body: string, mode = 0o755) => {
    mkdirSync(join(repo, dir), { recursive: true });
    writeFileSync(join(repo, dir, name), `#!/bin/sh\n${body}\n`, { mode });
  };
  const ran = (name: string) => existsSync(join(repo, name));

  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'commit-hooks-'));
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, 'a.txt'), 'a');
    await git('add', 'a.txt');
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  test('a .husky file git does not use is not run, and the installed hook decides', async () => {
    hook('.husky', 'pre-commit', 'touch husky-ran');
    hook('.git/hooks', 'pre-commit', 'echo refused by the installed hook; exit 1');
    const result = await commit(repo, 'message');
    expect(result.isErr()).toBe(true);
    expect(JSON.stringify(result._unsafeUnwrapErr())).toContain('refused by the installed hook');
    expect(ran('husky-ran')).toBe(false);
  });

  test('the other installed hooks still run beside a pre-commit', async () => {
    hook('.git/hooks', 'pre-commit', 'touch pre-commit-ran');
    hook('.git/hooks', 'commit-msg', 'grep -q "^fix" "$1" || { echo bad message; exit 1; }');
    expect((await commit(repo, 'message')).isErr()).toBe(true);
    expect(ran('pre-commit-ran')).toBe(true);
    expect((await commit(repo, 'fix: message')).isOk()).toBe(true);
  });

  test('a hook git would not run is not run by funny either', async () => {
    hook('.git/hooks', 'pre-commit', 'exit 1', 0o644);
    expect((await commit(repo, 'message')).isOk()).toBe(true);
  });

  test('core.hooksPath is honoured', async () => {
    await git('config', 'core.hooksPath', '.husky');
    hook('.husky', 'pre-commit', 'exit 1');
    expect((await commit(repo, 'message')).isErr()).toBe(true);
  });
});
