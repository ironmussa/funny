/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Stops machines nobody uses while work waits for one (openspec
 * factory-sandbox-capacity, D5), without the idle sweeper's ten minutes.
 *
 * Never one whose agent works or waits on an answer, that runs a command or
 * holds a watcher, or that a factory step used in the last minute
 * (`sandbox-use.ts`). Its work is copied first; without a copy it keeps running.
 */

import { errorMessage } from '@funny/shared/errors';
import { and, asc, eq, inArray, lte, notExists, or, isNull, notInArray } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { jobs, sandboxQueue, threads, threadSandboxes, watchers } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { ThreadSandboxControl } from './thread-sandbox-control.js';

/** Unused for this long: the next step of the same thread usually comes sooner. */
const RECLAIM_GRACE_MS = 60_000;
/** After a failed copy, before the same machine is tried again. */
const RETRY_AFTER_MS = 5 * 60_000;

const BUSY_THREAD_STATUSES = ['pending', 'running', 'waiting', 'setting_up'];

interface Reclaimable {
  threadId: string;
  userId: string;
}

/** The connection's running machines with nothing to do since `idleSince`, longest idle first. */
export function listReclaimable(
  connectionId: string,
  idleSince: string,
): ResultAsync<Reclaimable[], string> {
  const ofThread = (table: typeof jobs | typeof watchers | typeof sandboxQueue) =>
    eq(table.threadId, threadSandboxes.threadId);
  return ResultAsync.fromPromise(
    db
      .select({ threadId: threadSandboxes.threadId, userId: threadSandboxes.userId })
      .from(threadSandboxes)
      .leftJoin(threads, eq(threads.id, threadSandboxes.threadId))
      .where(
        and(
          eq(threadSandboxes.connectionId, connectionId),
          eq(threadSandboxes.state, 'running'),
          lte(threadSandboxes.updatedAt, idleSince),
          or(
            isNull(threads.id),
            and(
              notInArray(threads.status, BUSY_THREAD_STATUSES),
              lte(threads.updatedAt, idleSince),
            ),
          ),
          notExists(
            db
              .select({ id: jobs.id })
              .from(jobs)
              .where(
                and(
                  ofThread(jobs),
                  eq(jobs.status, 'running'),
                  notInArray(jobs.kind, ['agent_task', 'service']),
                ),
              ),
          ),
          notExists(
            db
              .select({ id: watchers.id })
              .from(watchers)
              .where(and(ofThread(watchers), inArray(watchers.status, ['pending', 'fired']))),
          ),
          // Its message is on the way.
          notExists(
            db
              .select({ id: sandboxQueue.threadId })
              .from(sandboxQueue)
              .where(ofThread(sandboxQueue)),
          ),
        ),
      )
      .orderBy(asc(threadSandboxes.updatedAt)),
    errorMessage,
  );
}

export function createSandboxReclaimer(deps: {
  control: Pick<ThreadSandboxControl, 'stop'>;
  backup(input: { userId: string; threadId: string }): ResultAsync<void, string>;
  list?: typeof listReclaimable;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const list = deps.list ?? listReclaimable;
  const retryAt = new Map<string, number>();

  async function reclaim({ threadId, userId }: Reclaimable, idleSince: string): Promise<boolean> {
    const copied = await deps.backup({ userId, threadId });
    if (copied.isErr()) {
      retryAt.set(threadId, now() + RETRY_AFTER_MS);
      log.warn('An idle sandbox keeps running: its work could not be copied', {
        namespace: 'thread-sandboxes',
        threadId,
        error: copied.error,
      });
      return false;
    }
    // Claimed only if it is still idle: a message may have come during the copy.
    const stopped = await deps.control.stop(threadId, { idleSince });
    if (stopped.isErr()) return false;
    metric('thread_sandboxes.reclaimed', 1, { unit: '1' });
    return true;
  }

  return {
    /** Stop up to `count` idle machines of the connection. Yields how many stopped. */
    async reclaim(connectionId: string, count: number): Promise<number> {
      const idleSince = new Date(now() - RECLAIM_GRACE_MS).toISOString();
      const candidates = await list(connectionId, idleSince);
      if (candidates.isErr()) {
        log.warn('Could not list idle sandboxes for waiting work', {
          namespace: 'thread-sandboxes',
          connectionId,
          error: candidates.error,
        });
        return 0;
      }
      for (const [threadId, at] of retryAt) if (at <= now()) retryAt.delete(threadId);
      let stopped = 0;
      for (const candidate of candidates.value) {
        if (stopped >= count) break;
        if (retryAt.has(candidate.threadId)) continue;
        if (await reclaim(candidate, idleSince)) stopped++;
      }
      return stopped;
    },
  };
}
