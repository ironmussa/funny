import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

import { lowerTestPriority, withTestQueue } from '../test-queue';

let dir: string;
let lock: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-test-queue-'));
  lock = join(dir, 'queue.lock');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const quiet = { pollMs: 5, log: () => {} };

describe('withTestQueue', () => {
  test('holds the lock while the run works and frees it after', async () => {
    const result = await withTestQueue(
      async () => {
        expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
        return 7;
      },
      { ...quiet, path: lock },
    );
    expect(result).toBe(7);
    expect(existsSync(lock)).toBe(false);
  });

  test('frees the lock when the run fails', async () => {
    await expect(
      withTestQueue(
        async () => {
          throw new Error('suite crashed');
        },
        { ...quiet, path: lock },
      ),
    ).rejects.toThrow('suite crashed');
    expect(existsSync(lock)).toBe(false);
  });

  test('two runs take turns: the second starts after the first ends', async () => {
    const events: string[] = [];
    const run = (name: string) =>
      withTestQueue(
        async () => {
          events.push(`${name} start`);
          await Bun.sleep(30);
          events.push(`${name} end`);
        },
        // The same process holds the lock in both: report it alive so the second waits.
        { ...quiet, path: lock, isAlive: () => true },
      );
    await Promise.all([run('a'), run('b')]);
    expect(events).toEqual(['a start', 'a end', 'b start', 'b end']);
  });

  test('waits while another live process holds the lock, and says so', async () => {
    writeFileSync(lock, '424242');
    const logs: string[] = [];
    let alive = true;
    setTimeout(() => {
      alive = false;
    }, 40);
    await withTestQueue(async () => undefined, {
      path: lock,
      pollMs: 5,
      isAlive: () => alive,
      log: (message) => logs.push(message),
    });
    expect(logs).toEqual(['tests: waiting for the test run of process 424242 to finish…']);
  });

  test('takes over a lock left by a process that ended', async () => {
    writeFileSync(lock, '424242');
    let ran = false;
    await withTestQueue(
      async () => {
        ran = true;
      },
      { ...quiet, path: lock, isAlive: () => false },
    );
    expect(ran).toBe(true);
  });

  test('FUNNY_TEST_QUEUE=off runs at once, without the lock', async () => {
    writeFileSync(lock, '424242');
    let ran = false;
    await withTestQueue(
      async () => {
        ran = true;
      },
      { ...quiet, path: lock, isAlive: () => true, env: { FUNNY_TEST_QUEUE: 'off' } },
    );
    expect(ran).toBe(true);
    expect(readFileSync(lock, 'utf8')).toBe('424242');
  });
});

describe('lowerTestPriority', () => {
  test('lowers this process to below normal priority', () => {
    const calls: [number, number][] = [];
    expect(lowerTestPriority({}, (pid, priority) => void calls.push([pid, priority]))).toBe(true);
    expect(calls).toEqual([[0, constants.priority.PRIORITY_BELOW_NORMAL]]);
  });

  test('FUNNY_TEST_PRIORITY=normal leaves it alone', () => {
    const calls: number[] = [];
    expect(
      lowerTestPriority({ FUNNY_TEST_PRIORITY: 'normal' }, (_pid, p) => void calls.push(p)),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  test('a platform that refuses it keeps running', () => {
    expect(
      lowerTestPriority({}, () => {
        throw new Error('EACCES');
      }),
    ).toBe(false);
  });
});
