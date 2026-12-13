/**
 * Data cleanups too slow to run as a startup migration.
 *
 * A migration runs before the server listens, and Railway kills a server that
 * does not answer its healthcheck within 300 s. Migration 166 deleted every
 * unread agent event in one statement; on the production `thread_events` table
 * that outlasted the healthcheck, the transaction rolled back, and every deploy
 * hung the same way. A cleanup here runs after the server listens, in batches
 * that each commit on their own, and is recorded in `_migrations` under its
 * own name once it has finished, so it runs to the end exactly once.
 */
import { createMigrationContext, type MigrationContext } from '@funny/shared/db/migrate';
import { sql } from 'drizzle-orm';

import { log } from '../lib/logger.js';
import { db, dbDialect } from './index.js';

interface DeferredCleanup {
  /** Recorded in `_migrations` once the cleanup has finished. */
  name: string;
  /** Delete one batch; true while rows matching the cleanup remain. */
  runBatch(ctx: MigrationContext): Promise<boolean>;
}

const BATCH_SIZE = 2000;
/** Pause between batches, so the cleanup never competes with requests for long. */
const BATCH_PAUSE_MS = 250;

/** What migration 166 used to delete: agent events no reader replays (only results and errors are). */
const UNREAD_AGENT_EVENT = sql`event_type LIKE 'agent:%' AND event_type NOT IN ('agent:result', 'agent:error')`;

const cleanups: DeferredCleanup[] = [
  {
    name: 'deferred_166_drop_unread_agent_events',
    async runBatch(ctx) {
      await ctx.exec(sql`
        DELETE FROM thread_events WHERE id IN (
          SELECT id FROM thread_events WHERE ${UNREAD_AGENT_EVENT} LIMIT ${BATCH_SIZE}
        )
      `);
      const left = await ctx.queryOne<{ id: string }>(
        sql`SELECT id FROM thread_events WHERE ${UNREAD_AGENT_EVENT} LIMIT 1`,
      );
      return left !== undefined;
    },
  },
];

/** The running cleanups. */
export interface DeferredCleanups {
  /** End them after the current batch; the next start resumes. */
  stop(): void;
  /** Settles once they have finished or stopped. */
  done: Promise<void>;
}

/**
 * Start the pending cleanups in the background. Call it once the server
 * listens; `stop()` ends them after the current batch (the next start resumes),
 * and `done` settles once they have finished or stopped.
 */
export function startDeferredCleanups(): DeferredCleanups {
  let stopped = false;
  const done = (async () => {
    const ctx = createMigrationContext(db, dbDialect);
    for (const cleanup of cleanups) {
      if (stopped) return;
      try {
        await runCleanup(ctx, cleanup, () => stopped);
      } catch (error) {
        // The next start tries again; the server keeps serving meanwhile.
        log.warn('Deferred cleanup failed', { namespace: 'db', cleanup: cleanup.name, error });
      }
    }
  })();
  return {
    stop() {
      stopped = true;
    },
    done,
  };
}

async function runCleanup(
  ctx: MigrationContext,
  cleanup: DeferredCleanup,
  isStopped: () => boolean,
): Promise<void> {
  const done = await ctx.queryOne<{ name: string }>(
    sql`SELECT name FROM _migrations WHERE name = ${cleanup.name}`,
  );
  if (done) return;
  const startedAt = Date.now();
  let batches = 0;
  log.info('Deferred cleanup started', { namespace: 'db', cleanup: cleanup.name });
  while (!isStopped()) {
    batches++;
    if (!(await cleanup.runBatch(ctx))) {
      await ctx.exec(
        sql`INSERT INTO _migrations (name, applied_at) VALUES (${cleanup.name}, ${new Date().toISOString()})`,
      );
      log.info('Deferred cleanup finished', {
        namespace: 'db',
        cleanup: cleanup.name,
        batches,
        durationMs: Date.now() - startedAt,
      });
      return;
    }
    await Bun.sleep(BATCH_PAUSE_MS);
  }
}
