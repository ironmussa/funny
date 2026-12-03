/**
 * Migration 156_threads_project_id_nullable: databases the runtime package
 * created had a NOT NULL `threads.project_id`, so creating a scratch thread
 * failed with a 500.
 */
import { describe, test, expect } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('156_threads_project_id_nullable migration', () => {
  test('a legacy database accepts scratch threads and keeps its rows', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');
    const ids = (table: string) =>
      db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table}`)).map((row) => row.id);
    const addThread = (id: string, projectId: string | null) =>
      db.run(sql`
        INSERT INTO threads (id, project_id, user_id, title, mode, created_at)
        VALUES (${id}, ${projectId}, 'u1', 'Title', 'local', '2026-01-01')
      `);
    const rerun = async () => {
      db.run(sql`DELETE FROM _migrations WHERE name = '156_threads_project_id_nullable'`);
      await autoMigrate();
    };

    // The legacy column, while the table is empty.
    db.run(sql`PRAGMA foreign_keys = ON`);
    db.run(sql`DROP INDEX IF EXISTS idx_threads_project`);
    db.run(sql`ALTER TABLE threads DROP COLUMN project_id`);
    db.run(sql`PRAGMA foreign_keys = OFF`);
    db.run(sql`
      ALTER TABLE threads ADD COLUMN project_id TEXT NOT NULL DEFAULT ''
      REFERENCES projects(id) ON DELETE CASCADE
    `);
    db.run(sql`PRAGMA foreign_keys = ON`);
    db.run(sql`CREATE INDEX idx_threads_project ON threads (project_id)`);
    db.run(sql`CREATE INDEX idx_threads_project_id ON threads (project_id)`);

    db.run(sql`
      INSERT INTO projects (id, name, path, user_id, created_at)
      VALUES ('p1', 'Project', '/p1', 'u1', '2026-01-01')
    `);
    addThread('t1', 'p1');
    db.run(sql`
      INSERT INTO messages (id, thread_id, role, content, timestamp)
      VALUES ('m1', 't1', 'user', 'hi', '2026-01-01')
    `);
    expect(() => addThread('s0', null)).toThrow();

    await rerun();

    addThread('s1', null);
    expect(ids('threads').sort()).toEqual(['s1', 't1']);
    expect(ids('messages')).toEqual(['m1']);
    expect(ids("threads WHERE project_id = 'p1'")).toEqual(['t1']);
    expect(() => addThread('t2', 'missing')).toThrow();

    // Idempotent on re-run.
    await rerun();
    expect(ids('messages')).toEqual(['m1']);

    // The project's deletion still reaches its threads, and only those.
    db.run(sql`DELETE FROM projects WHERE id = 'p1'`);
    expect(ids('threads')).toEqual(['s1']);
    expect(ids('messages')).toEqual([]);
  });
});
