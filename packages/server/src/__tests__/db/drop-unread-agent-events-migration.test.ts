/**
 * Migration 166_drop_unread_agent_events: the runner agent events nothing
 * reads are dropped; terminal agent events and timeline events stay.
 */
import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('166_drop_unread_agent_events migration', () => {
  test('keeps agent:result, agent:error and timeline events, drops the other agent events', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');

    const now = new Date().toISOString();
    db.run(sql`INSERT INTO threads (id, user_id, created_at) VALUES ('t1', 'u1', ${now})`);
    const types = [
      'agent:tool_output',
      'agent:tool_call',
      'agent:context_usage',
      'agent:init',
      'agent:result',
      'agent:error',
      'git:commit',
      'turn_outcome',
    ];
    for (const [i, type] of types.entries()) {
      db.run(sql`
        INSERT INTO thread_events (id, thread_id, event_type, data, created_at)
        VALUES (${`e${i}`}, 't1', ${type}, '{}', ${now})
      `);
    }
    db.run(sql`DELETE FROM _migrations WHERE name = '166_drop_unread_agent_events'`);

    await autoMigrate();

    const left = db
      .all<{ event_type: string }>(sql`SELECT event_type FROM thread_events ORDER BY event_type`)
      .map((row) => row.event_type);
    expect(left).toEqual(['agent:error', 'agent:result', 'git:commit', 'turn_outcome']);
  });
});
