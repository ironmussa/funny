import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { stopLeftoverProcesses } from '../../services/leftover-processes.js';

describe.skipIf(process.platform !== 'linux')('stopLeftoverProcesses', () => {
  let tmp: string;
  let dir: string;
  const started: Bun.Subprocess[] = [];

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'leftovers-'));
    dir = join(tmp, 'wt');
    mkdirSync(join(dir, 'app'), { recursive: true });
    mkdirSync(join(tmp, 'wt-2'));
  });

  afterEach(() => {
    for (const child of started.splice(0)) child.kill('SIGKILL');
    rmSync(tmp, { recursive: true, force: true });
  });

  function start(cwd: string, threadId?: string, command = ['sleep', '60']) {
    const env: Record<string, string> = { PATH: process.env.PATH ?? '' };
    if (threadId) env.FUNNY_THREAD_ID = threadId;
    const child = Bun.spawn(command, { cwd, env, stdout: 'pipe' });
    started.push(child);
    return child;
  }

  test('stops what an agent left in the folder, and nothing else', async () => {
    const left = start(join(dir, 'app'), 't1');
    const ofTheUser = start(dir);
    const besides = start(join(tmp, 'wt-2'), 't2');

    expect(await stopLeftoverProcesses(dir)).toEqual(['sleep']);

    await left.exited;
    expect(left.signalCode).toBe('SIGTERM');
    expect(ofTheUser.exitCode).toBeNull();
    expect(ofTheUser.signalCode).toBeNull();
    expect(besides.signalCode).toBeNull();
  });

  test('kills one that ignores the request to end', async () => {
    const left = start(dir, 't1', [
      'sh',
      '-c',
      'trap "" TERM; echo ready; while :; do sleep 1; done',
    ]);
    await left.stdout.getReader().read();
    await stopLeftoverProcesses(dir, 200);
    await left.exited;
    expect(left.signalCode).toBe('SIGKILL');
  });
});
