/**
 * SQLite database adapter.
 *
 * Uses Bun's native SQLite driver with WAL mode, foreign keys,
 * synchronous=FULL, a larger page cache, and periodic WAL checkpointing.
 */

import { chmodSync } from 'fs';

import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';

import { measureSqliteCalls } from '../measured-sqlite.js';
import type { DatabaseProvider } from '../provider.js';
import * as sqliteSchema from '../schema.sqlite.js';

export interface CreateSqliteOptions {
  /** Absolute path to the .db file */
  path: string;
  /** Optional logger */
  log?: { info: (msg: string, meta?: any) => void; warn: (msg: string, meta?: any) => void };
}

const noop = { info: () => {}, warn: () => {} };

/**
 * Create a SQLite DatabaseProvider with WAL mode, foreign keys, and periodic checkpointing.
 */
export function createSqliteProvider(options: CreateSqliteOptions): DatabaseProvider {
  // Dynamic import to avoid errors when bun:sqlite is not available
  // SAFETY: `require` returns any; these are the same modules the type imports name.
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  // SAFETY: `require` returns any; this is the same module the type import names.
  const { drizzle } = require('drizzle-orm/bun-sqlite') as typeof import('drizzle-orm/bun-sqlite');

  const logger = options.log ?? noop;
  const sqliteDb = measureSqliteCalls(new Database(options.path));

  // Restrict database file permissions to owner-only (0600)
  try {
    chmodSync(options.path, 0o600);
  } catch {
    logger.warn('Could not set restrictive permissions on database file', {
      namespace: 'db',
      path: options.path,
    });
  }

  sqliteDb.exec('PRAGMA journal_mode = WAL');
  sqliteDb.exec('PRAGMA foreign_keys = ON');
  sqliteDb.exec('PRAGMA busy_timeout = 5000');
  // synchronous stays FULL (the WAL default), on purpose: NORMAL can lose the
  // last commits on power loss or an OS crash, and those include runner event
  // receipts the server already acknowledged. The runner prunes acknowledged
  // events and trusts its own cursor on reconnect, so a lost receipt would
  // stall that execution.
  sqliteDb.exec('PRAGMA synchronous = FULL');
  // 32 MiB page cache (negative = KiB) instead of the 2 MiB default, and
  // in-memory temp tables for sorts and GROUP BY. 64 MiB held too much of the
  // server's resident memory for what the hot pages need.
  sqliteDb.exec('PRAGMA cache_size = -32768');
  sqliteDb.exec('PRAGMA temp_store = MEMORY');

  const WAL_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;
  const walCheckpointTimer = setInterval(() => {
    try {
      sqliteDb.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch (err) {
      logger.warn('WAL checkpoint failed', { namespace: 'db', error: err });
    }
  }, WAL_CHECKPOINT_INTERVAL_MS);
  if (walCheckpointTimer.unref) walCheckpointTimer.unref();

  const db: BunSQLiteDatabase<typeof sqliteSchema> = drizzle(sqliteDb, { schema: sqliteSchema });

  return {
    db,
    schema: sqliteSchema,
    dialect: 'sqlite',
    rawDriver: sqliteDb,
    async close() {
      clearInterval(walCheckpointTimer);
      try {
        sqliteDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {}
      try {
        sqliteDb.close();
        logger.info('Database closed', { namespace: 'db' });
      } catch (err) {
        logger.warn('Error closing database', { namespace: 'db', error: err });
      }
    },
  };
}
