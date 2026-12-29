/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Ends the commands and wakes left on a runner that may no longer work for
 * their thread: the project moved to another runner, the user chose another
 * general runner, or the runner was removed. No other runner inherits them
 * (`data-scope.ts`), since the process and the folder are on that machine, so
 * without this a command would stay `running`, and hold its thread, for good.
 * It ends as `orphaned`, never `killed`: nobody knows how it ended.
 *
 * Runs at startup and shortly after every change of runner scope. Each write is
 * a compare-and-set, so several server processes may run it at once.
 */

import type { JobKind } from '@funny/shared';
import { scheduleTask } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { jobHoldsThread } from '@funny/shared/job-kinds';
import { and, eq, ne } from 'drizzle-orm';

import { db } from '../db/index.js';
import { repos } from '../db/repos.js';
import { jobs, runners, threads, watchers } from '../db/schema.js';
import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { isSandboxThread } from './data-scope.js';
import type { BrowserEventSink } from './runner-ports.js';
import { onRunnerScopeChange, runnerLostWork } from './runner-scope.js';

type ToUser = Pick<BrowserEventSink, 'toUser'>;

const NS = 'orphaned-work';
/** One change of scope notifies several times: they share a sweep. */
const SWEEP_DELAY_MS = 1_000;

/** Whether the runner of a job or watcher lost it (`runnerId` null: no runner is known). */
async function isOrphaned(
  threadId: string,
  runnerId: string | null,
  projectId: string | null,
): Promise<boolean> {
  // A sandbox thread's work is its sandbox's, which ends it itself.
  if (await isSandboxThread(threadId)) return false;
  return runnerId === null || runnerLostWork(runnerId, projectId);
}

const threadColumns = {
  threadRunnerId: threads.runnerId,
  projectId: threads.projectId,
};

async function sweepJobs(browser: ToUser): Promise<number> {
  const rows = await db
    .select({ job: jobs, ...threadColumns })
    .from(jobs)
    .innerJoin(threads, eq(threads.id, jobs.threadId))
    .where(eq(jobs.status, 'running'));
  let ended = 0;
  for (const { job, threadRunnerId, projectId } of rows) {
    const runnerId = job.runnerId ?? threadRunnerId;
    if (!(await isOrphaned(job.threadId, runnerId, projectId))) continue;
    if (!(await repos.jobs().update(job.id, { status: 'orphaned' }))) continue;
    ended += 1;
    log.info('Command left on a runner without access', { namespace: NS, jobId: job.id, runnerId });
    const orphaned = await repos.jobs().getById(job.id);
    if (orphaned) {
      browser.toUser(job.userId, {
        type: 'job:updated',
        threadId: job.threadId,
        data: { job: orphaned },
      });
    }
    // SAFETY: jobs.kind is one of the kinds `data:job_insert` accepts.
    if (jobHoldsThread({ status: 'running', kind: job.kind as JobKind })) {
      await releaseThread(job.threadId, job.userId, runnerId, browser);
    }
  }
  return ended;
}

/**
 * A thread is kept `running` by its command. Without it nothing would end the
 * thread, unless another command holds it or its agent works on another runner.
 */
async function releaseThread(
  threadId: string,
  userId: string,
  lostRunnerId: string | null,
  browser: ToUser,
): Promise<void> {
  const running = await db
    .select({ kind: jobs.kind })
    .from(jobs)
    .where(and(eq(jobs.threadId, threadId), eq(jobs.status, 'running')));
  // SAFETY: jobs.kind is one of the kinds `data:job_insert` accepts.
  if (running.some((job) => jobHoldsThread({ status: 'running', kind: job.kind as JobKind })))
    return;
  const others = await db
    .select({ activeThreadIds: runners.activeThreadIds })
    .from(runners)
    .where(and(eq(runners.userId, userId), ne(runners.id, lostRunnerId ?? '')));
  if (others.some((runner) => runner.activeThreadIds?.includes(`"${threadId}"`))) return;

  const now = new Date().toISOString();
  const interrupted = await db
    .update(threads)
    .set({ status: 'interrupted', completedAt: now, updatedAt: now })
    .where(and(eq(threads.id, threadId), eq(threads.status, 'running')))
    .returning({ id: threads.id });
  if (interrupted.length === 0) return;
  browser.toUser(userId, { type: 'agent:status', threadId, data: { status: 'interrupted' } });
}

async function sweepWatchers(browser: ToUser): Promise<number> {
  const rows = await db
    .select({ watcher: watchers, ...threadColumns })
    .from(watchers)
    .innerJoin(threads, eq(threads.id, watchers.threadId))
    .where(eq(watchers.status, 'pending'));
  let ended = 0;
  for (const { watcher, threadRunnerId, projectId } of rows) {
    const runnerId = watcher.runnerId ?? threadRunnerId;
    if (!(await isOrphaned(watcher.threadId, runnerId, projectId))) continue;
    // Only as it was read: one the agent re-armed since belongs to another runner.
    const cancelled = await repos
      .watchers()
      .update(watcher.id, { status: 'cancelled' }, { expectedNextWakeAt: watcher.nextWakeAt });
    if (!cancelled) continue;
    ended += 1;
    log.info('Wake left on a runner without access', {
      namespace: NS,
      watcherId: watcher.id,
      runnerId,
    });
    browser.toUser(watcher.userId, {
      type: 'watcher:cancelled',
      threadId: watcher.threadId,
      data: { watcher: { ...watcher, status: 'cancelled' } },
    });
  }
  return ended;
}

/** One pass over the running commands and pending wakes of every user. */
export async function sweepOrphanedWork(browser: ToUser): Promise<void> {
  const ended = { job: await sweepJobs(browser), watcher: await sweepWatchers(browser) };
  for (const [kind, count] of Object.entries(ended)) {
    if (count === 0) continue;
    metric('background_work.orphaned', count, { unit: '1', type: 'sum', attributes: { kind } });
  }
}

/** Sweeps now and after every change of runner scope. Answers how to stop. */
export function startOrphanedWorkSweep(browser: ToUser): () => void {
  let pending: ReturnType<typeof scheduleTask> | null = null;
  const sweepSoon = () => {
    pending?.cancel();
    pending = scheduleTask(
      async () => {
        try {
          await sweepOrphanedWork(browser);
        } catch (error) {
          log.error('Orphaned work sweep failed', { namespace: NS, error: errorMessage(error) });
        }
      },
      SWEEP_DELAY_MS,
      { unref: true },
    );
  };
  const unsubscribe = onRunnerScopeChange(sweepSoon);
  sweepSoon();
  return () => {
    unsubscribe();
    pending?.cancel();
  };
}
