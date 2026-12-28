import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { sqlOperationName } from '@funny/shared/db/measured-sqlite';
import { eq, sql } from 'drizzle-orm';

import { createSqliteProvider } from '../db/adapters/sqlite.js';
import type { DatabaseProvider } from '../db/provider.js';
import * as schema from '../db/schema.sqlite.js';
import { expectInstance } from './helpers/assertions.js';
import { recordSlowCalls } from './helpers/slow-calls.js';

const { instanceSettings } = schema;

describe('sqlOperationName', () => {
  test.each([
    ['select "id" from "threads" where "id" = ?', 'SELECT threads'],
    ['INSERT OR IGNORE INTO grpc_operation_outbox (a) VALUES (?)', 'INSERT grpc_operation_outbox'],
    ['update "threads" set "title" = ?', 'UPDATE threads'],
    ['DELETE FROM grpc_event_replay WHERE sequence = 1', 'DELETE grpc_event_replay'],
    ['CREATE TABLE IF NOT EXISTS messages (id TEXT)', 'CREATE messages'],
    ['PRAGMA wal_checkpoint(PASSIVE)', 'PRAGMA wal_checkpoint(PASSIVE)'],
    ['PRAGMA busy_timeout = 5000', 'PRAGMA busy_timeout'],
    ['BEGIN', 'BEGIN'],
  ])('%s', (statement, name) => {
    expect(sqlOperationName(statement)).toBe(name);
  });

  test('takes nothing from a literal or a comment', () => {
    expect(
      sqlOperationName(
        "-- from secret_note\nSELECT 'it''s from secret_path' /* from secret_other */ FROM threads",
      ),
    ).toBe('SELECT threads');
    expect(sqlOperationName("SELECT 'from secret_path'")).toBe('SELECT');
  });
});

describe('a measured SQLite connection', () => {
  let provider: DatabaseProvider;
  let raw: Database;
  let slow: ReturnType<typeof recordSlowCalls>;
  let now = 0;
  let commitCost = 0;
  let wasInTransaction = false;

  beforeEach(() => {
    provider = createSqliteProvider({ path: ':memory:' });
    raw = expectInstance(provider.rawDriver, Database);
    raw.exec('CREATE TABLE instance_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
    raw.exec('CREATE TABLE notes (body TEXT)');
    // SQL that spends time on the test's clock.
    raw.function('spend', (ms: number) => {
      now += ms;
      return ms;
    });
    now = 0;
    commitCost = 0;
    wasInTransaction = false;
    slow = recordSlowCalls(() => {
      // The first reading after the transaction ends sees what ending it cost.
      if (wasInTransaction && !raw.inTransaction) now += commitCost;
      wasInTransaction = raw.inTransaction;
      return now;
    });
  });

  afterEach(async () => {
    slow.stop();
    vi.useRealTimers();
    await provider.close();
  });

  test('reports a slow statement by verb and table, without its values', () => {
    raw.query('INSERT INTO notes SELECT ? WHERE spend(150) > 0').run('private text');
    expect(slow.operations()).toEqual(['INSERT notes']);
    expect(slow.points[0]?.value).toBe(150);
    expect(JSON.stringify(slow.points)).not.toContain('private');
    expect(raw.query('SELECT body FROM notes').get()).toEqual({ body: 'private text' });
  });

  test('reports nothing for fast statements', () => {
    raw.query('INSERT INTO notes SELECT ? WHERE spend(99) > 0').run('a');
    expect(raw.query('SELECT body FROM notes').values()).toEqual([['a']]);
    expect(slow.points).toEqual([]);
  });

  test('a cached statement is the same object and is reported once per slow call', () => {
    const text = 'SELECT spend(?) AS ms FROM (SELECT 1)';
    const statement = raw.query<{ ms: number }, [number]>(text);
    expect(raw.query<{ ms: number }, [number]>(text)).toBe(statement);
    expect(statement.get(200)).toEqual({ ms: 200 });
    expect(slow.operations()).toEqual(['SELECT']);
  });

  test('reports the statements Drizzle prepares and runs', () => {
    const { db } = provider;
    db.insert(instanceSettings)
      .values({ key: 'a', value: sql`spend(120)`, updatedAt: 'now' })
      .run();
    const rows = db
      .select({ key: instanceSettings.key, ms: sql<number>`spend(130)` })
      .from(instanceSettings)
      .where(eq(instanceSettings.key, 'a'))
      .all();
    expect(rows).toEqual([{ key: 'a', ms: 130 }]);
    expect(slow.operations()).toEqual(['INSERT instance_settings', 'SELECT instance_settings']);
  });

  test('reports a slow commit apart from the work of its transaction', () => {
    commitCost = 300;
    const result = provider.db.transaction((tx: typeof provider.db) => {
      tx.insert(instanceSettings).values({ key: 'a', value: 'b', updatedAt: 'now' }).run();
      return 'done';
    });
    expect(result).toBe('done');
    expect(slow.points.map((point) => [point.opts.attributes.operation, point.value])).toEqual([
      ['transaction.commit', 300],
      ['transaction', 300],
    ]);
  });

  test('a transaction that is slow only as a whole is reported', () => {
    raw.transaction(() => {
      raw.query('SELECT spend(60)').get();
      raw.query('SELECT spend(60)').get();
    })();
    expect(slow.operations()).toEqual(['transaction']);
  });

  test('a transaction that throws still rolls back and rethrows its error', () => {
    commitCost = 300;
    const failure = new Error('stop');
    const work = raw.transaction(() => {
      raw.query('INSERT INTO notes VALUES (?)').run('lost');
      throw failure;
    });
    let caught: unknown;
    try {
      work();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(raw.inTransaction).toBe(false);
    expect(raw.query('SELECT body FROM notes').all()).toEqual([]);
    expect(slow.operations()).toEqual(['transaction.rollback', 'transaction']);
  });

  test('transactions keep their arguments, receiver, variants and nesting', () => {
    const insert = raw.transaction(function (this: unknown, body: string) {
      raw.query('INSERT INTO notes VALUES (?)').run(body);
      return [this, body];
    });
    const receiver = {};
    expect(insert.call(receiver, 'a')).toEqual([receiver, 'a']);
    expect(insert.immediate.call(receiver, 'b')[1]).toBe('b');
    expect(insert.exclusive.call(receiver, 'c')[1]).toBe('c');

    raw.transaction(() => {
      insert.call(receiver, 'd');
      const undone = raw.transaction(() => {
        insert.call(receiver, 'e');
        throw new Error('undo e');
      });
      expect(() => undone()).toThrow('undo e');
    })();
    expect(raw.query('SELECT body FROM notes').values().flat()).toEqual(['a', 'b', 'c', 'd']);
  });

  test('the periodic checkpoint is reported under its own name', async () => {
    slow.stop();
    vi.useFakeTimers();
    const checkpointed = createSqliteProvider({ path: ':memory:' });
    let reads = 0;
    slow = recordSlowCalls(() => (reads += 400));
    try {
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(slow.operations()).toEqual(['PRAGMA wal_checkpoint(PASSIVE)']);
    } finally {
      slow.stop();
      await checkpointed.close();
    }
  });
});
