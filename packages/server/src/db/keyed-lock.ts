/**
 * @domain subdomain: Persistence
 * @domain subdomain-type: supporting
 * @domain type: infrastructure-adapter
 * @domain layer: infrastructure
 *
 * A check and its write as one step, for a rule no single UPDATE can hold (a
 * count under a limit): one at a time per key in this process, and on
 * PostgreSQL in one transaction holding an advisory lock on the key, so the
 * writers of other server instances wait too (SQLite runs one server).
 */

import { sql, type SQL } from 'drizzle-orm';

import { db, dbDialect, withDatabaseTransaction } from './index.js';

/** What node-postgres answers a raw query with; the lock's rows are not read. */
interface RawQueryResult {
  rows: object[];
}

/** Per key: the tail of the in-process chain. */
const chains = new Map<string, Promise<unknown>>();

/** Hold a PostgreSQL advisory lock on `key` until the transaction ends. */
async function lockAcrossServers(key: string): Promise<void> {
  // SAFETY: only called on the Postgres dialect, whose Drizzle database has `execute`.
  const pg = db as { execute?: (query: SQL) => Promise<RawQueryResult> };
  await pg.execute?.(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

/** Run `work` while no other holder of `key` runs, on any server. Never nest one key in itself. */
export function withKeyedLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(() =>
    withDatabaseTransaction(async () => {
      if (dbDialect === 'pg') await lockAcrossServers(key);
      return work();
    }),
  );
  const tail = run.catch(() => undefined);
  chains.set(key, tail);
  void tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return run;
}
