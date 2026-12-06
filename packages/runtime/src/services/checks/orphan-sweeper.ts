/**
 * Runs `sweepOrphanRunsIn` over every user's `checks` folder: once at startup
 * for what earlier runner processes left behind, then every minute for runs
 * whose owner died while this runner runs (see `run-owner.ts`).
 */

import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import { shutdownManager, ShutdownPhase } from '../shutdown-manager.js';
import { sweepOrphanRunsIn, type SweepOptions } from './run-owner.js';

const NS = 'checks';

/** How often the runner looks for runs whose owner died while it runs. */
export const ORPHAN_SWEEP_MS = 60_000;

/** The `checks` folders of every user under the OS temp dir (`funny-<userId>/checks`). */
function checkDirs(root: string): string[] {
  try {
    return readdirSync(root)
      .filter((name) => name.startsWith('funny-'))
      .map((name) => join(root, name, 'checks'));
  } catch {
    return [];
  }
}

export function sweepOrphanRuns(options: SweepOptions & { root?: string }): number {
  let ended = 0;
  for (const dir of checkDirs(options.root ?? tmpdir())) {
    try {
      ended += sweepOrphanRunsIn(dir, options);
    } catch (error) {
      log.warn('could not sweep orphan check runs', {
        namespace: NS,
        dir,
        error: errorMessage(error),
      });
    }
  }
  if (ended > 0) log.info('ended check runs whose owner is gone', { namespace: NS, ended });
  return ended;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startOrphanRunSweeper(): void {
  if (timer) return;
  sweepOrphanRuns({ unowned: true });
  timer = setInterval(() => sweepOrphanRuns({ unowned: false }), ORPHAN_SWEEP_MS);
  timer.unref?.();
}

export function stopOrphanRunSweeper(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

shutdownManager.register(
  'check-orphan-sweeper',
  () => stopOrphanRunSweeper(),
  ShutdownPhase.SERVICES,
);
