/**
 * Which process owns a `funny_run_checks` run, so a run whose owner died is
 * ended instead of being followed forever.
 *
 * A run's progress file says `running` until the process that started it
 * (the runner for a synchronous run, `run-cli` for a background one) closes
 * it. When that process dies without closing it (a runner restart, a reboot,
 * a killed job), the file stays `running` and every card that shows the run
 * re-reads it every second, for good. Before it opens the progress file, the
 * owner writes `<runId>.owner` with its pid beside it, and removes it when it
 * closes the run. `sweepOrphanRunsIn` ends a `running` file whose owner is gone.
 *
 * No logger here: `run-cli` (a background run's process) imports this through
 * `runner.ts`, and stays a small process.
 */

import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

const OWNER_SUFFIX = '.owner';
const PLAN_SUFFIX = '.plan.json';

export function ownerPathFor(progressPath: string): string {
  return progressPath.replace(/\.json$/, OWNER_SUFFIX);
}

/** Marks the calling process as the run's owner. */
export function claimRun(progressPath: string, pid: number = process.pid): void {
  writeFileSync(ownerPathFor(progressPath), String(pid), { mode: 0o600 });
}

export function releaseRun(progressPath: string): void {
  rmSync(ownerPathFor(progressPath), { force: true });
}

/**
 * Ends a run this process still owns as failed: one that never started (it was
 * cancelled in the queue, or its job ended before it took the run over).
 */
export function abandonRun(progressPath: string): void {
  if (readOwner(ownerPathFor(progressPath)) !== process.pid) return;
  endRun(progressPath, Date.now());
  releaseRun(progressPath);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    // SAFETY: process.kill only throws system errors, which carry `code`.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readOwner(path: string): number | null {
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// Test and task progress files share these fields; the rest is kept as is.
const runningFile = z.object({ status: z.literal('running') }).passthrough();

/** Ends a run left `running` as failed, as `finalizeOwnProgress` does for a killed command. */
function endRun(progressPath: string, at: number): boolean {
  let text: string;
  try {
    text = readFileSync(progressPath, 'utf8');
  } catch {
    return false;
  }
  const parsed = parseStoredJson(runningFile, text, 'check progress');
  if (!parsed.ok) return false;
  const run = { ...parsed.value, status: 'failed', finishedAt: at, updatedAt: at };
  const tmp = `${progressPath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(run));
  renameSync(tmp, progressPath);
  return true;
}

export interface SweepOptions {
  /**
   * Also end `running` files that have no owner file. Only at startup: a run
   * started by an earlier runner (one from before owner files, or a
   * synchronous run of a runner that died) has none, and no process will
   * close it. While the runner runs, a run that is just starting may not have
   * written its owner yet, so it is left alone.
   */
  unowned: boolean;
  now?: () => number;
  alive?: (pid: number) => boolean;
}

/** Ends the runs of one `checks` folder whose owner is gone; returns how many. */
export function sweepOrphanRunsIn(dir: string, options: SweepOptions): number {
  const alive = options.alive ?? isAlive;
  const now = options.now ?? Date.now;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  const present = new Set(names);
  let ended = 0;

  for (const name of names) {
    if (name.endsWith(OWNER_SUFFIX)) {
      if (endOwnedRun(dir, name, alive, now)) ended++;
    } else if (options.unowned && isUnownedRun(name, present)) {
      if (endRun(join(dir, name), now())) ended++;
    }
  }
  return ended;
}

/** Ends the run of an owner file whose process is gone, and removes the file. */
function endOwnedRun(
  dir: string,
  ownerName: string,
  alive: (pid: number) => boolean,
  now: () => number,
): boolean {
  const pid = readOwner(join(dir, ownerName));
  if (pid !== null && alive(pid)) return false;
  const progressPath = join(dir, ownerName.slice(0, -OWNER_SUFFIX.length) + '.json');
  const ended = endRun(progressPath, now());
  rmSync(join(dir, ownerName), { force: true });
  return ended;
}

/** A run's progress file (not a plan) that has no owner file beside it. */
function isUnownedRun(name: string, present: Set<string>): boolean {
  if (!name.endsWith('.json') || name.endsWith(PLAN_SUFFIX)) return false;
  return !present.has(name.replace(/\.json$/, OWNER_SUFFIX));
}
