/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: StorageCleanupRun, StorageCleanupStore
 *
 * When the storage cleanup runs on its own (openspec `storage-cleanup`): once
 * after startup (runners need a moment to connect), when the user changes the
 * policy, and hourly. Each user's run is taken with a compare-and-set on
 * `next_run_at` (`claimRun`), so several server processes run it once. One
 * user's runs never overlap within a process.
 */
import type { CleanupReport } from '@funny/shared/worktree-cleanup';

import { log } from '../../lib/logger.js';
import type { BrowserEventSink } from '../runner-ports.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { type CleanupRunTrigger, liveCleanupRun } from './run.js';
import * as store from './store.js';

const HOUR_MS = 60 * 60 * 1000;
/** How often due users are looked for. */
const TICK_MS = 5 * 60 * 1000;
/** The startup run waits this long for runners to reconnect. */
const STARTUP_DELAY_MS = 2 * 60 * 1000;

type RunCleanup = (userId: string, trigger: CleanupRunTrigger) => Promise<CleanupReport>;

let runCleanup: RunCleanup | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
const running = new Map<string, Promise<CleanupReport>>();

/** Runs a user's cleanup unless one is already running for them (then answers that one). */
function runOnce(userId: string, trigger: CleanupRunTrigger): Promise<CleanupReport> | null {
  if (!runCleanup) return null;
  const current = running.get(userId);
  if (current) return current;
  const run = runCleanup(userId, trigger).finally(() => running.delete(userId));
  running.set(userId, run);
  return run;
}

async function tick(trigger: 'startup' | 'hourly'): Promise<void> {
  const users = await store.listScheduledUsers();
  const now = Date.now();
  for (const { userId, nextRunAt } of users) {
    const due = trigger === 'startup' || !nextRunAt || Date.parse(nextRunAt) <= now;
    if (!due) continue;
    const next = new Date(now + HOUR_MS).toISOString();
    if (!(await store.claimRun(userId, nextRunAt, next))) continue;
    // A run whose policy just changed is reported as such.
    const reason: CleanupRunTrigger =
      trigger === 'hourly' && !nextRunAt ? 'settings-changed' : trigger;
    await runOnce(userId, reason)?.catch((error) =>
      log.error('Storage cleanup run failed', {
        namespace: 'storage-cleanup',
        userId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function safeTick(trigger: 'startup' | 'hourly'): void {
  void tick(trigger).catch((error) =>
    log.error('Storage cleanup tick failed', {
      namespace: 'storage-cleanup',
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

export function startStorageCleanup(
  ports: RunnerPorts,
  browserEvents?: Pick<BrowserEventSink, 'toUser'>,
): void {
  runCleanup = liveCleanupRun(ports, browserEvents);
  startupTimer = setTimeout(() => safeTick('startup'), STARTUP_DELAY_MS);
  timer = setInterval(() => safeTick('hourly'), TICK_MS);
  log.info('Storage cleanup scheduler started', { namespace: 'storage-cleanup' });
}

export function stopStorageCleanup(): void {
  if (timer) clearInterval(timer);
  if (startupTimer) clearTimeout(startupTimer);
  timer = null;
  startupTimer = null;
  runCleanup = null;
}

/**
 * The policy changed: run now (when cleanup applies) and start the hourly
 * count again. The claim keeps another process from running it too.
 */
export async function onPolicyChanged(userId: string): Promise<void> {
  const next = new Date(Date.now() + HOUR_MS).toISOString();
  if (!(await store.claimRun(userId, null, next))) return;
  const policy = await store.getPolicy(userId);
  if (!policy.enabled) return;
  void runOnce(userId, 'settings-changed')?.catch(() => {});
}

/** "Delete now": runs the rules at once, whatever the automatic switch, and answers the report. */
export async function runNow(userId: string): Promise<CleanupReport | null> {
  const run = runOnce(userId, 'manual');
  return run ? await run : null;
}
