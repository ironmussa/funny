import { Database } from 'bun:sqlite';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';

import { measureSqliteCalls } from '@funny/shared/db/measured-sqlite';

/**
 * Open a runner-local SQLite file only its owner can read. The mode is set
 * before SQLite opens it: the `-wal` and `-shm` files take the main file's mode
 * when they are created, and the rows are in the `-wal` file first.
 */
export function openPrivateDatabase(path: string): Database {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, 'a', 0o600));
    for (const file of [path, `${path}-wal`, `${path}-shm`]) {
      if (existsSync(file)) chmodSync(file, 0o600);
    }
  }
  const database = measureSqliteCalls(new Database(path, { create: true, strict: true }));
  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA synchronous = FULL');
  return database;
}
