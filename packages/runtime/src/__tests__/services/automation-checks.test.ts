/**
 * An automation's check on real git repositories: what it sees, what counts as
 * a finding, what makes it fail, and what it must not touch or know.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { executeSync } from '@funny/core/git';
import { sleep } from '@funny/shared/async';
import type { CheckResult } from '@funny/shared/contracts/automation-checks';
import { automationCheck } from '@funny/shared/contracts/automations';

import {
  cancelCheckJob,
  type CheckOwner,
  readCheckJob,
  runCheck,
  runThreadCheck,
  startCheckJob,
} from '../../services/automation-checks.js';

setDefaultTimeout(60_000);

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  return executeSync('git', [...identity, ...args], { cwd }).stdout.trim();
}

/** A checkout on another branch with unsaved work, whose default branch has `todo.txt`. */
function repo(config?: { postCreate: string[] }): string {
  const origin = tempDir('funny-check-origin-');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const path = tempDir('funny-check-repo-');
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'todo.txt'), 'one\ntwo\n');
  if (config) writeFileSync(join(path, '.funny.json'), JSON.stringify(config));
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'first');
  git(path, 'remote', 'add', 'origin', origin);
  git(path, 'push', '-q', 'origin', 'main');
  git(path, 'checkout', '-q', '-b', 'mine');
  writeFileSync(join(path, 'todo.txt'), 'half edited\n');
  return path;
}

function check(
  projectPath: string,
  definition: { command: string; findings_exit_codes?: number[]; timeout_minutes?: number },
  signal = new AbortController().signal,
): Promise<CheckResult> {
  return runCheck({ projectPath, check: automationCheck.parse(definition) }, signal);
}

const reasonOf = (result: CheckResult) => (result.ok ? '' : result.reason);

describe('automation check', () => {
  test('sees the default branch and leaves the checkout as it was', async () => {
    const path = repo();
    const result = await check(path, { command: 'cat todo.txt; echo; echo changed > todo.txt' });

    expect(result).toEqual({
      ok: true,
      branch: 'main',
      commit: git(path, 'rev-parse', 'origin/main'),
      lines: ['one', 'two'],
    });
    expect(readFileSync(join(path, 'todo.txt'), 'utf8')).toBe('half edited\n');
    expect(git(path, 'branch', '--show-current')).toBe('mine');
    expect(git(path, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  test('sees a commit pushed after the last fetch', async () => {
    const path = repo();
    const other = tempDir('funny-check-other-');
    git(other, 'clone', '-q', git(path, 'remote', 'get-url', 'origin'), '.');
    writeFileSync(join(other, 'todo.txt'), 'three\n');
    git(other, 'commit', '-qam', 'second');
    git(other, 'push', '-q', 'origin', 'main');

    expect(await check(path, { command: 'cat todo.txt' })).toMatchObject({ lines: ['three'] });
  });

  test("runs the project's setup first, and fails when it fails", async () => {
    const ready = repo({ postCreate: ['echo prepared > ready.txt'] });
    expect(await check(ready, { command: 'cat ready.txt' })).toMatchObject({ lines: ['prepared'] });

    const broken = repo({ postCreate: ['echo no network >&2; exit 3'] });
    const reason = reasonOf(await check(broken, { command: 'echo never' }));
    expect(reason).toContain('exited 3');
    expect(reason).toContain('no network');
  });

  test('an exit code that is listed is a good check', async () => {
    const definition = { command: 'echo found; exit 1', findings_exit_codes: [0, 1] };
    expect(await check(repo(), definition)).toMatchObject({ ok: true, lines: ['found'] });
  });

  test('any other exit code fails, also of the first command of a pipe', async () => {
    const result = await check(repo(), {
      command: '(echo half; echo tool broke >&2; exit 2) | cat',
    });
    expect(reasonOf(result)).toBe('the command exited 2: tool broke');
  });

  test('a command past its time is stopped and fails', async () => {
    const definition = { command: 'sleep 30', findings_exit_codes: [0], timeout_minutes: 0.005 };
    const request = { projectPath: repo(), check: definition };
    const reason = reasonOf(await runCheck(request, new AbortController().signal));
    expect(reason).toContain('took longer than');
  });

  test('too many findings fail', async () => {
    expect(reasonOf(await check(repo(), { command: 'seq 5001' }))).toContain('5001 findings');
  });

  test('too much output fails', async () => {
    const result = await check(repo(), { command: 'head -c 6000000 /dev/zero | tr "\\0" x' });
    expect(result.ok).toBe(false);
  });

  test('a repository that cannot be fetched fails', async () => {
    const path = repo();
    git(path, 'remote', 'set-url', 'origin', join(tmpdir(), 'funny-check-missing'));
    expect(reasonOf(await check(path, { command: 'echo x' }))).toContain('could not be fetched');
  });

  test('the environment holds no secret', async () => {
    const names = ['GH_TOKEN', 'ANTHROPIC_API_KEY', 'SSH_AUTH_SOCK', 'FUNNY_CHECK_PLAIN'];
    const before = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = 'value-of-the-runner';
    try {
      const command = names.map((name) => `echo ${name}=$${name}`).join('; ');
      expect(await check(repo(), { command })).toMatchObject({
        lines: [
          'GH_TOKEN=',
          'ANTHROPIC_API_KEY=',
          'SSH_AUTH_SOCK=',
          'FUNNY_CHECK_PLAIN=value-of-the-runner',
        ],
      });
    } finally {
      names.forEach((name, i) => {
        if (before[i] === undefined) delete process.env[name];
        else process.env[name] = before[i];
      });
    }
  });

  test("a run's check works in its thread's workspace and names its commit", async () => {
    const projectPath = repo();
    const path = join(tempDir('funny-check-workspace-'), 'w');
    git(projectPath, 'worktree', 'add', '-q', '-b', 'auto', path, 'origin/main');
    const request = {
      projectPath,
      check: automationCheck.parse({ command: 'cat todo.txt; pwd; touch left-behind' }),
      workspace: { path, branch: 'main' },
    };
    const { signal } = new AbortController();
    expect(await runThreadCheck(request, signal)).toEqual({
      ok: true,
      branch: 'main',
      commit: git(projectPath, 'rev-parse', 'origin/main'),
      lines: ['one', 'two', realpathSync(path)],
    });
    // No other worktree was made, and the workspace is not reset.
    expect(git(projectPath, 'worktree', 'list').split('\n')).toHaveLength(2);
    expect(git(path, 'status', '--porcelain')).toBe('?? left-behind');
  });

  test('a cancelled job is killed, its checkout removed, and it is gone', async () => {
    const projectPath = repo();
    const owner: CheckOwner = { scope: 'project:p1', userId: 'alice' };
    const definition = automationCheck.parse({ command: 'touch started; sleep 60' });
    const id = startCheckJob(owner, (signal) =>
      runCheck({ projectPath, check: definition }, signal),
    );
    expect(readCheckJob(owner, id)).toEqual({ state: 'running' });
    expect(readCheckJob({ ...owner, userId: 'bob' }, id)).toBeNull();
    expect(cancelCheckJob({ ...owner, userId: 'bob' }, id)).toBe(false);

    await sleep(500);
    expect(cancelCheckJob(owner, id)).toBe(true);
    expect(readCheckJob(owner, id)).toBeNull();
    for (let i = 0; i < 100 && git(projectPath, 'worktree', 'list').includes('\n'); i++) {
      await sleep(50);
    }
    expect(git(projectPath, 'worktree', 'list')).not.toContain('\n');
  });

  test('a finished job answers its result', async () => {
    const owner: CheckOwner = { scope: 'project:p1', userId: 'alice' };
    const definition = automationCheck.parse({ command: 'cat todo.txt' });
    const id = startCheckJob(owner, (signal) =>
      runCheck({ projectPath: repo(), check: definition }, signal),
    );
    let answer = readCheckJob(owner, id);
    for (let i = 0; i < 200 && answer?.state === 'running'; i++) {
      await sleep(50);
      answer = readCheckJob(owner, id);
    }
    expect(answer).toMatchObject({ state: 'done', result: { ok: true, lines: ['one', 'two'] } });
  });
});
