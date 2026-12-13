/**
 * Migrations run in a transaction that holds their locks (an ALTER TABLE takes
 * the whole table). On PostgreSQL the app's `db` is a pool: a query through it
 * runs on another connection, which waits on those locks while the migration
 * waits on it. Migration 173 hung the production server's boot that way until
 * Railway's healthcheck killed it. SQLite has one connection, so no test with
 * it can see the hang: this one keeps the app's `db` out of migrations.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dir, '../../db/migrate.ts'), 'utf8');

describe('server migrations', () => {
  test('query through the migration context, never through the app database', () => {
    const appDbQueries = source
      .split('\n')
      .map((line, index) => ({ line: line.trim(), number: index + 1 }))
      .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*'))
      .filter(({ line }) =>
        /\bdb\s*\.\s*(select|update|insert|delete|execute|run|all|get|transaction)\b|\bawait db\b\s*$/.test(
          line,
        ),
      )
      .map(({ line, number }) => `migrate.ts:${number}: ${line}`);

    expect(appDbQueries).toEqual([]);
  });
});
