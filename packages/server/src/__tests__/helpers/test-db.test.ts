/**
 * `createTestDb()` clones a snapshot of the migrated database kept on disk
 * (see `test-db.ts`). Its key covers the migration sources; this test covers
 * what the key cannot see, e.g. a migration that reads another file: the clone
 * must have exactly the schema a fresh `autoMigrate` builds.
 */
import { describe, expect, test } from 'bun:test';

import { createSqliteDatabase } from '@funny/shared/db/connection';

import { runWithDatabase } from '../../db/index.js';
import { autoMigrate } from '../../db/migrate.js';
import { TEST_DB_TEMPLATE_DIR, createTestDb } from './test-db.js';

interface SchemaRow {
  type: string;
  name: string;
  sql: string | null;
}

const ISO_TIME = /'\d{4}-\d{2}-\d{2}T[\d:.]+Z'/g;

const SCHEMA_QUERY = `SELECT type, name, sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`;

async function freshlyMigratedSchema(): Promise<SchemaRow[]> {
  const connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
  if (!connection.sqlite) throw new Error('the SQLite connection has no raw driver');
  const provider = {
    db: connection.db,
    schema: connection.schema,
    dialect: 'sqlite' as const,
    rawDriver: connection.sqlite,
    close: () => connection.close(),
  };
  await runWithDatabase(provider, () => autoMigrate());
  const rows = connection.sqlite.query<SchemaRow, []>(SCHEMA_QUERY).all();
  connection.close();
  return rows;
}

describe('createTestDb', () => {
  test('has exactly the schema the migrations build', async () => {
    const expected = await freshlyMigratedSchema();
    const { sqlite } = createTestDb();
    const actual = sqlite.query<SchemaRow, []>(SCHEMA_QUERY).all();

    // One migration writes the time it ran as a column default.
    const describeRows = (rows: SchemaRow[]) =>
      rows.map((r) => `${r.type} ${r.name}: ${r.sql?.replace(ISO_TIME, '<time>')}`);
    expect(
      describeRows(actual),
      `the migrated test database is stale; delete ${TEST_DB_TEMPLATE_DIR} and run again`,
    ).toEqual(describeRows(expected));
    expect(actual.filter((r) => r.type === 'table').length).toBeGreaterThan(60);
  });

  test('turns foreign keys on', () => {
    const { sqlite } = createTestDb();
    expect(sqlite.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get()).toEqual({
      foreign_keys: 1,
    });
  });

  test('every call returns an independent database', () => {
    const first = createTestDb();
    const second = createTestDb();
    first.sqlite.exec(
      "INSERT INTO projects (id, name, path, user_id, created_at) VALUES ('p1', 'P', '/p', 'u1', 'now')",
    );
    const count = (db: typeof first) =>
      db.sqlite.query<{ n: number }, []>('SELECT count(*) AS n FROM projects').get()?.n;
    expect(count(first)).toBe(1);
    expect(count(second)).toBe(0);
  });
});
