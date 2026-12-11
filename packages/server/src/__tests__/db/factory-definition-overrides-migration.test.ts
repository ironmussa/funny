/**
 * Migration 173_factory_definition_overrides (openspec
 * factory-definition-and-measurement, task 2.2): backfills `overridden_fields`
 * on existing `factory_settings` rows from values differing from built-in
 * defaults, and adds `definition_commit` on `factory_runs`.
 */
import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('173_factory_definition_overrides migration', () => {
  test('backfills overridden_fields only for columns differing from defaults', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');
    const run = (q: ReturnType<typeof sql>) => db.run(q);
    const all = <T>(q: ReturnType<typeof sql>) => db.all<T>(q);

    // Rewind to pre-173 shape.
    run(sql.raw('ALTER TABLE factory_settings DROP COLUMN overridden_fields'));
    run(sql.raw('ALTER TABLE factory_runs DROP COLUMN definition_commit'));
    run(
      sql`INSERT INTO projects (id, name, path, user_id, created_at) VALUES ('p', 'p', '/p', 'u', '2026-01-01')`,
    );
    // Default row.
    run(
      sql`INSERT INTO factory_settings (id, project_id, user_id, enabled, created_at, updated_at) VALUES ('f-default', 'p', 'u1', 1, '2026-01-01', '2026-01-01')`,
    );
    // Row with non-default max_concurrent and auto_merge.
    run(
      sql`INSERT INTO factory_settings (id, project_id, user_id, enabled, max_concurrent, auto_merge, created_at, updated_at) VALUES ('f-custom', 'p', 'u2', 1, 5, 'all', '2026-01-01', '2026-01-01')`,
    );

    run(sql`DELETE FROM _migrations WHERE name = '173_factory_definition_overrides'`);
    await autoMigrate();

    const rows = all<{ id: string; overridden_fields: string | null }>(
      sql`SELECT id, overridden_fields FROM factory_settings ORDER BY id`,
    );
    expect(rows).toEqual([
      { id: 'f-custom', overridden_fields: JSON.stringify(['maxConcurrent', 'autoMerge']) },
      { id: 'f-default', overridden_fields: JSON.stringify([]) },
    ]);
  });
});
