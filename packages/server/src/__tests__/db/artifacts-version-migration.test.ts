/**
 * Migration 192 (openspec board-artifacts): artifacts get a `version` and a
 * `last_edit`. A form saved before it reads as version 1 with no edit.
 */
import { beforeAll, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('artifacts version migration', () => {
  let db: (typeof import('../../db/index.js'))['db'];

  beforeAll(async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db = (await import('../../db/index.js')).db;

    // The table as it was before 192, holding a form.
    db.run(sql`ALTER TABLE artifacts DROP COLUMN version`);
    db.run(sql`ALTER TABLE artifacts DROP COLUMN last_edit`);
    db.run(sql`DELETE FROM _migrations WHERE name = '192_artifacts_version'`);
    db.run(sql`
      INSERT INTO artifacts (id, user_id, type, title, content, created_at)
      VALUES ('a1', 'u1', 'form', 'Pricing', '{}', '2026-12-18T00:00:00.000Z')
    `);
  });

  test('an existing form reads as version 1 with no edit, and a re-run changes nothing', async () => {
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    await autoMigrate();

    const rows = db.all<{ version: number; last_edit: string | null }>(
      sql`SELECT version, last_edit FROM artifacts WHERE id = 'a1'`,
    );
    expect(rows).toEqual([{ version: 1, last_edit: null }]);
  });
});
