/**
 * Builds the database `createTestDb()` clones: an empty in-memory SQLite
 * database migrated by the server's real migrations (`autoMigrate`), written
 * to the path given as the only argument.
 *
 * `createTestDb()` runs this script in a subprocess when the snapshot for the
 * current migration sources is missing (see `test-db.ts`), so the test process
 * keeps its own `db` singleton and `createTestDb()` stays synchronous.
 *
 * Usage: bun test-db-template.ts <output .sqlite path>
 */
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { createSqliteDatabase } from '@funny/shared/db/connection';

const output = process.argv[2];
if (!output) {
  console.error('usage: bun test-db-template.ts <output .sqlite path>');
  process.exit(2);
}

const { setConnection } = await import('../../db/index.js');
const { autoMigrate } = await import('../../db/migrate.js');

const connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
if (!connection.sqlite) throw new Error('the SQLite connection has no raw driver');
setConnection(connection);
await autoMigrate();
const bytes = connection.sqlite.serialize();
connection.close();

// Write beside the target and rename, so a test process running at the same
// time never reads half a file; a second writer's rename is harmless.
const dir = dirname(output);
mkdirSync(dir, { recursive: true });
const partial = `${output}.${process.pid}.tmp`;
writeFileSync(partial, bytes);
renameSync(partial, output);

// Snapshots of older migration sources (other keys) are no longer used here.
for (const name of readdirSync(dir)) {
  if (name.endsWith('.sqlite') && name !== basename(output)) {
    rmSync(join(dir, name), { force: true });
  }
}

// Imported server modules may leave timers behind; the work is done.
process.exit(0);
