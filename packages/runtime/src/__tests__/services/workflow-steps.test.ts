/** The steps the server asks for: one execution per key, several at once, stopped whole. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RuntimeActionProvider } from '../../services/pipeline-adapter.js';
import {
  getWorkflowStep,
  startWorkflowStep,
  type StepThread,
  stopWorkflowStep,
} from '../../services/workflow-steps.js';

let thread: StepThread;
let count = 0;

beforeEach(() => {
  const cwd = mkdtempSync(join(tmpdir(), 'funny-workflow-steps-'));
  thread = { id: `t-${++count}`, projectId: 'p1', userId: 'alice', cwd };
});
afterEach(() => rmSync(thread.cwd, { recursive: true, force: true }));

const command = (script: string, more: { timeoutMs?: number; cwd?: string } = {}) => ({
  kind: 'command' as const,
  command: script,
  ...more,
});

async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const value = read();
    if (value) return value;
    await Bun.sleep(10);
  }
  throw new Error('it did not happen');
}

const resultOf = (key: string) =>
  until(() => {
    const step = getWorkflowStep(thread.id, key);
    return step?.state === 'done' && step.result;
  });

describe('workflow steps', () => {
  test('a key starts one process, however often it is asked for', async () => {
    const action = command('echo once >> log; sleep 0.1; cat log');
    expect(startWorkflowStep(thread, 'k', action)).toEqual({ state: 'running' });
    startWorkflowStep(thread, 'k', action);
    expect(await resultOf('k')).toEqual({ ok: true, output: 'once' });
    expect(startWorkflowStep(thread, 'k', action)).toMatchObject({ state: 'done' });
    expect(readFileSync(join(thread.cwd, 'log'), 'utf8')).toBe('once\n');
  });

  test('two keys run at the same time', async () => {
    // Each waits for the other's file: one after the other, neither would end.
    const waitFor = (mine: string, other: string) =>
      command(`touch ${mine}; while [ ! -e ${other} ]; do sleep 0.01; done`, { timeoutMs: 3_000 });
    startWorkflowStep(thread, 'a', waitFor('a', 'b'));
    startWorkflowStep(thread, 'b', waitFor('b', 'a'));
    expect((await resultOf('a')).ok).toBe(true);
    expect((await resultOf('b')).ok).toBe(true);
  });

  test('stop ends the command and what it started', async () => {
    startWorkflowStep(thread, 'k', command('(sleep 0.6; touch survived) & touch started; wait'));
    await until(() => existsSync(join(thread.cwd, 'started')));
    expect(stopWorkflowStep(thread.id, 'k')).toBe(true);
    expect(await resultOf('k')).toMatchObject({ ok: false, error: 'The command was stopped' });
    await Bun.sleep(800);
    expect(existsSync(join(thread.cwd, 'survived'))).toBe(false);
  });

  test('a failure carries its exit code and output, and a script stops at its first one', async () => {
    startWorkflowStep(thread, 'k', command('echo before\nexit 3\necho after'));
    expect(await resultOf('k')).toEqual({
      ok: false,
      output: 'before',
      error: 'The command exited 3:\nbefore',
    });
    startWorkflowStep(thread, 'k2', command('false\necho after'));
    expect((await resultOf('k2')).ok).toBe(false);
  });

  test('a command that takes too long says so, and a folder is taken from the checkout', async () => {
    startWorkflowStep(thread, 'slow', command('sleep 5', { timeoutMs: 50 }));
    expect((await resultOf('slow')).error).toBe('The command took too long');
    await Bun.write(join(thread.cwd, 'sub/file'), 'here');
    startWorkflowStep(thread, 'sub', command('cat file', { cwd: 'sub' }));
    expect((await resultOf('sub')).output).toBe('here');
  });

  test('a key belongs to its thread, and an unknown one is unknown', async () => {
    startWorkflowStep(thread, 'k', command('true'));
    await resultOf('k');
    expect(getWorkflowStep('another', 'k')).toBeNull();
    expect(getWorkflowStep(thread.id, 'nope')).toBeNull();
    expect(stopWorkflowStep(thread.id, 'nope')).toBe(false);
  });
});

describe('a step started again after its result was lost', () => {
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], {
      cwd: thread.cwd,
    })
      .stdout.toString()
      .trim();

  test('takes the commit it had made, and only that one', async () => {
    using gitCommit = spyOn(RuntimeActionProvider.prototype, 'gitCommit').mockResolvedValue({
      ok: false,
      error: 'nothing to commit',
    });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'Save it');
    const commit = { kind: 'commit' as const, message: 'Save it' };

    startWorkflowStep(thread, 'again', { ...commit, again: true });
    expect(await resultOf('again')).toMatchObject({ ok: true, sha: git('rev-parse', 'HEAD') });
    startWorkflowStep(thread, 'first', commit);
    expect((await resultOf('first')).ok).toBe(false);
    startWorkflowStep(thread, 'other', { ...commit, message: 'Another', again: true });
    expect((await resultOf('other')).ok).toBe(false);

    // Something is staged: the commit failed for another reason.
    await Bun.write(join(thread.cwd, 'new'), 'x');
    git('add', 'new');
    startWorkflowStep(thread, 'staged', { ...commit, again: true });
    expect((await resultOf('staged')).ok).toBe(false);
    expect(gitCommit).toHaveBeenCalledTimes(4);
  });

  test('takes the pull request it had opened', async () => {
    const url = 'https://github.com/o/r/pull/117';
    using createPr = spyOn(RuntimeActionProvider.prototype, 'createPr').mockResolvedValue({
      ok: false,
      error: `a pull request for branch "b" into branch "main" already exists:\n${url}\n`,
    });
    const open = { kind: 'pull-request' as const, title: 'T' };
    startWorkflowStep(thread, 'again', { ...open, again: true });
    expect(await resultOf('again')).toEqual({ ok: true, output: url });
    startWorkflowStep(thread, 'first', open);
    expect((await resultOf('first')).ok).toBe(false);
    expect(createPr).toHaveBeenCalledTimes(2);
  });
});
