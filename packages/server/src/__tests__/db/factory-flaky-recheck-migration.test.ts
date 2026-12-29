/**
 * Migration 202612282014_factory_flaky_recheck: the re-check of a red base
 * commit on its incident, and one row per flaky test of a repository.
 */
import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

describe('202612282014_factory_flaky_recheck migration', () => {
  test('keeps the incidents of before, and refuses a second row for one test', async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    const { db } = await import('../../db/index.js');
    const run = (q: ReturnType<typeof sql>) => db.run(q);

    // Rewind to an incident of before the migration, and run it again.
    run(sql`DROP TABLE factory_flaky_tests`);
    run(sql`ALTER TABLE factory_incidents DROP COLUMN recheck`);
    run(sql`ALTER TABLE factory_incidents DROP COLUMN seen_sha`);
    run(sql`DELETE FROM _migrations WHERE name = '202612282014_factory_flaky_recheck'`);
    run(
      sql`INSERT INTO factory_incidents (id, repo, base_branch, state, red_sha, candidates, opened_by_factory, opened_at)
          VALUES ('i1', 'o/r', 'main', 'open', 'abc', '[]', 'f1', '2026-12-01')`,
    );
    await autoMigrate();

    expect(
      db.all<Record<string, unknown>>(sql`SELECT id, recheck, seen_sha FROM factory_incidents`),
    ).toEqual([{ id: 'i1', recheck: null, seen_sha: null }]);
    const insert = (id: string, repo: string) =>
      run(
        sql`INSERT INTO factory_flaky_tests (id, repo, key, title, times_seen, last_seen_at, factory_id)
            VALUES (${id}, ${repo}, 'k', 't', 1, '2026-12-28', 'f1')`,
      );
    insert('a', 'o/r');
    expect(() => insert('b', 'o/r')).toThrow();
    insert('c', 'o/other');
  });
});
