// Runs the local test suites without taking the machine from the person using
// it: one test run at a time on the whole machine (a second push, `bun run
// test` or another agent's push waits its turn), below normal priority, so the
// dev server, the browser and the editor keep answering while the suites use
// the cores left over.
//
// FUNNY_TEST_QUEUE=off runs at once without waiting; FUNNY_TEST_PRIORITY=normal
// keeps the normal priority.

import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { constants, setPriority, tmpdir } from 'node:os';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

/** The lock every local test run of this machine takes, whatever checkout it runs in. */
export const TEST_QUEUE_LOCK = join(tmpdir(), 'funny-test-queue.lock');

/**
 * Lowers this process to below normal priority. The suites it starts after
 * inherit it (Windows priority classes and Unix nice values both pass to child
 * processes), so they get the cores nothing else wants.
 */
export function lowerTestPriority(
  env: Env = process.env,
  set: (pid: number, priority: number) => void = setPriority,
): boolean {
  if (env.FUNNY_TEST_PRIORITY === 'normal') return false;
  try {
    set(0, constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch {
    // A platform that refuses it runs the suites at normal priority, as before.
    return false;
  }
}

/** Whether a process with `pid` is running (a process of another user counts). */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // SAFETY: process.kill throws a Node system error, which carries `code`.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The pid written in the lock, or null when it cannot be read. */
function lockHolder(path: string): number | null {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Takes the lock if it is free; false when another process holds it. */
function tryTakeLock(path: string): boolean {
  try {
    const fd = openSync(path, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch (error) {
    // SAFETY: openSync throws a Node system error, which carries `code`.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function releaseLock(path: string): void {
  if (lockHolder(path) !== process.pid) return;
  try {
    unlinkSync(path);
  } catch {
    // Already gone: nothing to release.
  }
}

export interface TestQueueOptions {
  env?: Env;
  path?: string;
  pollMs?: number;
  isAlive?: (pid: number) => boolean;
  log?: (message: string) => void;
}

/**
 * Runs `work` once no other local test run holds the machine's lock, and frees
 * it after. A lock left by a process that ended (a killed push) is taken over.
 */
export async function withTestQueue<T>(
  work: () => Promise<T>,
  {
    env = process.env,
    path = TEST_QUEUE_LOCK,
    pollMs = 2_000,
    isAlive = processIsAlive,
    log = console.log,
  }: TestQueueOptions = {},
): Promise<T> {
  if (env.FUNNY_TEST_QUEUE === 'off') return work();
  let waitingOn: number | null = null;
  while (!tryTakeLock(path)) {
    const holder = lockHolder(path);
    if (holder === null || !isAlive(holder)) {
      // Left by a run that ended without freeing it.
      try {
        unlinkSync(path);
      } catch {
        // Another waiter removed it first.
      }
      continue;
    }
    if (holder !== waitingOn) {
      log(`tests: waiting for the test run of process ${holder} to finish…`);
      waitingOn = holder;
    }
    await Bun.sleep(pollMs);
  }
  const release = () => releaseLock(path);
  process.once('exit', release);
  try {
    return await work();
  } finally {
    process.off('exit', release);
    release();
  }
}
