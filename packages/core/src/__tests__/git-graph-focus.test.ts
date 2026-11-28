process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getGraphLog, isFocusBranchName, resolveGraphFocus } from '../git/index.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-graph-focus-' + Date.now());

function git(repo: string, args: string[]): string {
  return executeSync('git', args, { cwd: repo }).stdout.trim();
}

function commit(repo: string, file: string, message: string) {
  writeFileSync(resolve(repo, file), message);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', message]);
}

/**
 * main: root ─ m1 ──────────── m2
 *               \                \
 * lane:          l1 ─ merge(fix) ─ merge(main)
 *                 \     /
 * fix:             \  f1
 * pending:          p1          (forked from lane, never merged)
 */
function initRepo(): string {
  const repo = resolve(TMP, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@test.com']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['branch', '-M', 'main']);
  commit(repo, 'root.txt', 'root');
  commit(repo, 'm1.txt', 'm1');
  git(repo, ['checkout', '-b', 'lane']);
  commit(repo, 'l1.txt', 'l1');
  git(repo, ['checkout', '-b', 'pending']);
  commit(repo, 'p1.txt', 'p1');
  git(repo, ['checkout', 'lane']);
  git(repo, ['checkout', '-b', 'fix']);
  commit(repo, 'f1.txt', 'f1');
  git(repo, ['checkout', 'lane']);
  git(repo, ['merge', '--no-ff', 'fix', '-m', 'merge fix into lane']);
  git(repo, ['checkout', 'main']);
  commit(repo, 'm2.txt', 'm2');
  git(repo, ['checkout', 'lane']);
  git(repo, ['merge', '--no-ff', 'main', '-m', 'merge main into lane']);
  return repo;
}

async function focusedMessages(repo: string, includePending: boolean): Promise<string[]> {
  const focus = (
    await resolveGraphFocus(repo, { branch: 'lane', base: 'main', includePending })
  )._unsafeUnwrap();
  const log = (await getGraphLog(repo, { limit: 50, revisions: focus.revisions }))._unsafeUnwrap();
  return log.map((entry) => entry.message);
}

describe('resolveGraphFocus', () => {
  beforeEach(() => mkdirSync(TMP, { recursive: true }));
  afterEach(() => rmSync(TMP, { recursive: true, force: true }));

  it('shows the branch and what was merged into it, without the base history', async () => {
    const repo = initRepo();
    const messages = await focusedMessages(repo, false);
    expect(messages).toEqual(
      expect.arrayContaining(['merge main into lane', 'merge fix into lane', 'f1', 'l1']),
    );
    expect(messages).not.toContain('m2');
    expect(messages).not.toContain('root');
    expect(messages).not.toContain('p1');
  });

  it('adds the branches forked from it that are not merged back when asked', async () => {
    const repo = initRepo();
    const focus = (
      await resolveGraphFocus(repo, { branch: 'lane', base: 'main', includePending: true })
    )._unsafeUnwrap();
    expect(focus.pendingRefs).toEqual(['refs/heads/pending']);
    expect(await focusedMessages(repo, true)).toContain('p1');
  });

  it('pins the tip of the branch', async () => {
    const repo = initRepo();
    const focus = (await resolveGraphFocus(repo, { branch: 'lane', base: 'main' }))._unsafeUnwrap();
    expect(focus.tip).toBe(git(repo, ['rev-parse', 'lane']));
    expect(focus.baseRef).toBe('refs/heads/main');
  });

  it('hides no history when the branch is already merged into the base', async () => {
    const repo = initRepo();
    git(repo, ['checkout', 'main']);
    git(repo, ['merge', '--ff-only', 'lane']);
    const focus = (await resolveGraphFocus(repo, { branch: 'lane', base: 'main' }))._unsafeUnwrap();
    expect(focus.baseRef).toBeNull();
  });

  it('refuses an unknown branch and names that are not plain branch names', async () => {
    const repo = initRepo();
    expect((await resolveGraphFocus(repo, { branch: 'nope' })).isErr()).toBe(true);
    for (const name of ['--output=/tmp/x', 'main..lane', 'main@{1}', 'a b']) {
      expect(isFocusBranchName(name)).toBe(false);
      expect((await resolveGraphFocus(repo, { branch: name })).isErr()).toBe(true);
    }
  });
});
