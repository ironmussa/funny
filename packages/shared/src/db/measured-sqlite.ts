/**
 * Reports the slow synchronous calls of a `bun:sqlite` connection
 * (`lib/slow-sync-call.ts`). Every statement and commit runs on the event loop,
 * and with `synchronous = FULL` each commit waits for the disk.
 */

import type { Database, Statement } from 'bun:sqlite';

import { endSyncCall, startSyncCall } from '../lib/slow-sync-call.js';

const TABLE =
  /\b(?:from|into|update|join|table(?:\s+if\s+(?:not\s+)?exists)?)\s+["`[]?([a-z_]\w*)/i;

/**
 * A statement's verb and first table (`INSERT messages`), or the pragma
 * (`PRAGMA wal_checkpoint(PASSIVE)`). Literals and comments are dropped first,
 * so no value written in the SQL can end up in the name.
 */
export function sqlOperationName(sql: string): string {
  const code = sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').trim();
  const pragma = /^pragma\s+(\w+(?:\(\w+\))?)/i.exec(code);
  if (pragma) return `PRAGMA ${pragma[1]}`;
  const verb = /^[a-z]+/i.exec(code)?.[0].toUpperCase() ?? 'SQL';
  const table = TABLE.exec(code)?.[1];
  return table ? `${verb} ${table}` : verb;
}

/** `original`, timed: same receiver, arguments, result and errors. */
function timed<This, Args extends unknown[], Result>(
  original: (this: This, ...args: Args) => Result,
  nameOf: () => string,
): (this: This, ...args: Args) => Result {
  return function (...args) {
    const startedAt = startSyncCall();
    try {
      return original.apply(this, args);
    } finally {
      endSyncCall(startedAt, nameOf);
    }
  };
}

function measureStatement(statement: Statement, sql: string): void {
  const nameOf = () => sqlOperationName(sql);
  statement.run = timed(statement.run, nameOf);
  statement.all = timed(statement.all, nameOf);
  statement.get = timed(statement.get, nameOf);
  statement.values = timed(statement.values, nameOf);
  statement.raw = timed(statement.raw, nameOf);
}

/** Times a method of the database that takes its SQL first. */
function timedSql<Args extends unknown[], Result>(
  original: (this: Database, sql: string, ...args: Args) => Result,
  onResult?: (result: Result, sql: string) => void,
): (this: Database, sql: string, ...args: Args) => Result {
  return function (sql, ...args) {
    const startedAt = startSyncCall();
    let result: Result;
    try {
      result = original.call(this, sql, ...args);
    } finally {
      endSyncCall(startedAt, () => sqlOperationName(sql));
    }
    onResult?.(result, sql);
    return result;
  };
}

const transactionNames = new WeakMap<object, string>();

/** Names the transaction that runs `work`: `<name>`, and `<name>.commit` for its commit. */
export function namedTransaction<T>(name: string, work: () => T): () => T {
  transactionNames.set(work, name);
  return work;
}

/** Any function a transaction runs; the caller of `transaction` keeps its real type. */
type Work = Parameters<Database['transaction']>[0];

/** `run`, telling `onEnd` when it ends and whether it returned. */
function withEnd<This, Args extends unknown[], Result>(
  run: (this: This, ...args: Args) => Result,
  onEnd: (returned: boolean) => void,
): (this: This, ...args: Args) => Result {
  return function (...args) {
    let returned = false;
    try {
      const result = run.apply(this, args);
      returned = true;
      return result;
    } finally {
      onEnd(returned);
    }
  };
}

/**
 * bun:sqlite runs a transaction's BEGIN and COMMIT with statements of its own,
 * which `prepare` never sees. The commit is what remains after the work ends.
 */
function timedTransaction(original: Database['transaction']) {
  return function (this: Database, work: Work) {
    const name = transactionNames.get(work) ?? 'transaction';
    let workEnd: { at: number; name: string } | null = null;
    const transaction = original.call(
      this,
      withEnd(work, (returned) => {
        workEnd = { at: startSyncCall(), name: `${name}.${returned ? 'commit' : 'rollback'}` };
      }),
    );
    const endTransaction = () => {
      // Null when BEGIN failed: there was nothing to commit.
      const end = workEnd;
      workEnd = null;
      if (end) endSyncCall(end.at, () => end.name);
    };
    const timedRun = (run: Work) => timed(withEnd(run, endTransaction), () => name);
    const variants = {
      default: timedRun(transaction),
      deferred: timedRun(transaction.deferred),
      immediate: timedRun(transaction.immediate),
      exclusive: timedRun(transaction.exclusive),
    };
    // As bun:sqlite does: each variant carries all of them.
    for (const variant of Object.values(variants)) {
      Object.assign(variant, variants, { database: this });
    }
    return variants.default;
  };
}

/**
 * Times the synchronous calls of `database` in place and returns it: preparing
 * and running statements, `exec` / `run`, and transactions with their commit.
 * Rows read through `Statement.iterate` are not timed (nothing here uses it).
 */
export function measureSqliteCalls(database: Database): Database {
  // `query` gives the same cached statement again: time it once.
  const cached = new WeakSet<Statement>();
  // SAFETY: `timedSql` keeps the receiver, arguments and result; the cast only
  // gives back the type parameters of the generic method.
  database.prepare = timedSql(database.prepare, measureStatement) as Database['prepare'];
  // SAFETY: as for `prepare`.
  database.query = timedSql(database.query, (statement, sql) => {
    if (cached.has(statement)) return;
    cached.add(statement);
    measureStatement(statement, sql);
  }) as Database['query'];
  database.run = timedSql(database.run);
  database.exec = timedSql(database.exec);
  // SAFETY: the function it returns carries the variants bun:sqlite gives it.
  database.transaction = timedTransaction(database.transaction) as Database['transaction'];
  return database;
}
