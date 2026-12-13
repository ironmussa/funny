/**
 * The runner agent events nothing reads are dropped; terminal agent events and
 * timeline events stay. Migration 166 used to delete them before the server
 * listened, which outlasted Railway's healthcheck on the production table: the
 * delete now runs after startup, in batches (db/deferred-cleanups.ts).
 */
import { beforeAll, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

const KEPT = ['agent:error', 'agent:result', 'git:commit', 'turn_outcome'];
const DROPPED = ['agent:tool_call', 'agent:context_usage', 'agent:init'];
/** More than one cleanup batch (2000 rows). */
const TOOL_OUTPUTS = 2500;

describe('dropping unread agent events', () => {
  let db: (typeof import('../../db/index.js'))['db'];

  beforeAll(async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db = (await import('../../db/index.js')).db;

    const now = new Date().toISOString();
    db.run(sql`INSERT INTO threads (id, user_id, created_at) VALUES ('t1', 'u1', ${now})`);
    const insert = (id: string, type: string) =>
      db.run(sql`
        INSERT INTO thread_events (id, thread_id, event_type, data, created_at)
        VALUES (${id}, 't1', ${type}, '{}', ${now})
      `);
    for (const type of [...KEPT, ...DROPPED]) insert(type, type);
    for (let i = 0; i < TOOL_OUTPUTS; i++) insert(`out-${i}`, 'agent:tool_output');
  });

  const eventCount = () =>
    db.all<{ n: number }>(sql`SELECT COUNT(*) AS n FROM thread_events`)[0]?.n ?? 0;

  test('migration 166 deletes nothing before the server listens', async () => {
    db.run(sql`DELETE FROM _migrations WHERE name = '166_drop_unread_agent_events'`);
    const { autoMigrate } = await import('../../db/migrate.js');

    await autoMigrate();

    expect(eventCount()).toBe(KEPT.length + DROPPED.length + TOOL_OUTPUTS);
  });

  test('the deferred cleanup drops them in batches, records itself, and runs once', async () => {
    const { startDeferredCleanups } = await import('../../db/deferred-cleanups.js');

    await startDeferredCleanups().done;

    const left = db
      .all<{ event_type: string }>(sql`SELECT event_type FROM thread_events ORDER BY event_type`)
      .map((row) => row.event_type);
    expect(left).toEqual(KEPT);
    const recorded = db.all<{ name: string }>(
      sql`SELECT name FROM _migrations WHERE name = 'deferred_166_drop_unread_agent_events'`,
    );
    expect(recorded).toHaveLength(1);

    // Once recorded, a later start leaves new rows of that kind alone.
    db.run(sql`
      INSERT INTO thread_events (id, thread_id, event_type, data, created_at)
      VALUES ('late', 't1', 'agent:tool_output', '{}', ${new Date().toISOString()})
    `);
    await startDeferredCleanups().done;
    expect(eventCount()).toBe(KEPT.length + 1);
  });
});
