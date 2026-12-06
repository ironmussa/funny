// Regression: a check run whose process died (a runner restart, a reboot, a
// killed background job) left its progress file `running`, and every card that
// showed it re-read the file every second, for hours.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sweepOrphanRuns } from '../../../services/checks/orphan-sweeper.js';
import {
  claimRun,
  ownerPathFor,
  releaseRun,
  sweepOrphanRunsIn,
} from '../../../services/checks/run-owner.js';

let dir: string;

const LIVE = 111;
const DEAD = 222;
const alive = (pid: number) => pid === LIVE;
const now = () => 5_000;

function writeRun(name: string, status: string): string {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, JSON.stringify({ version: 1, status, startedAt: 1_000, updatedAt: 2_000 }));
  return path;
}

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-run-owner-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('sweepOrphanRunsIn', () => {
  test('ends a running run whose owner died, and removes its owner file', () => {
    const path = writeRun('dead', 'running');
    claimRun(path, DEAD);

    expect(sweepOrphanRunsIn(dir, { unowned: false, alive, now })).toBe(1);

    expect(read(path)).toMatchObject({ status: 'failed', finishedAt: 5_000, updatedAt: 5_000 });
    expect(existsSync(ownerPathFor(path))).toBe(false);
  });

  test('leaves a run whose owner is alive', () => {
    const path = writeRun('live', 'running');
    claimRun(path, LIVE);

    expect(sweepOrphanRunsIn(dir, { unowned: false, alive, now })).toBe(0);

    expect(read(path).status).toBe('running');
    expect(existsSync(ownerPathFor(path))).toBe(true);
  });

  test('ends an unowned running run only at startup', () => {
    const path = writeRun('old', 'running');

    // While the runner runs, a run that is starting may not have its owner yet.
    expect(sweepOrphanRunsIn(dir, { unowned: false, alive, now })).toBe(0);
    expect(read(path).status).toBe('running');

    expect(sweepOrphanRunsIn(dir, { unowned: true, alive, now })).toBe(1);
    expect(read(path).status).toBe('failed');
  });

  test('never touches a finished run or a background run plan', () => {
    const done = writeRun('done', 'passed');
    const plan = join(dir, 'job.plan.json');
    writeFileSync(plan, JSON.stringify({ status: 'running' }));

    expect(sweepOrphanRunsIn(dir, { unowned: true, alive, now })).toBe(0);

    expect(read(done).status).toBe('passed');
    expect(read(plan).status).toBe('running');
  });

  test('a closed run leaves no owner behind', () => {
    const path = writeRun('closed', 'passed');
    claimRun(path, LIVE);
    releaseRun(path);

    expect(existsSync(ownerPathFor(path))).toBe(false);
  });
});

describe('sweepOrphanRuns', () => {
  test("sweeps every user's checks folder under the root", () => {
    const checks = join(dir, 'funny-user1', 'checks');
    mkdirSync(checks, { recursive: true });
    const path = join(checks, 'run.json');
    writeFileSync(path, JSON.stringify({ status: 'running', startedAt: 1, updatedAt: 1 }));
    mkdirSync(join(dir, 'other', 'checks'), { recursive: true });

    expect(sweepOrphanRuns({ root: dir, unowned: true, alive, now })).toBe(1);
    expect(read(path).status).toBe('failed');
  });
});
