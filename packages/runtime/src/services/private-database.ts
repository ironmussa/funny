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

/**
 * Sets whether the next commits of a database opened with `openPrivateDatabase`
 * wait for the disk: FULL (how it opens) or NORMAL. A power cut can lose the
 * last NORMAL commits, never one before a FULL commit, which syncs them too.
 * SQLite ignores the change inside a transaction, so make it before.
 */
export function diskWaits(database: Database): (level: 'FULL' | 'NORMAL') => void {
  let current = 'FULL';
  return (level) => {
    if (level === current) return;
    database.exec(`PRAGMA synchronous = ${level}`);
    current = level;
  };
}
