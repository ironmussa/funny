# Proposal

## Why

`packages/server/src/__tests__/helpers/test-db.ts` (1228 lines) builds the database of the
server's unit tests from 43 `CREATE TABLE` statements written by hand. Nothing compares them
with the database the server really runs on: the real one is built by the 152 migrations of
`db/migrate.ts`, whose result `schema-drift.test.ts` already checks against `schema.sqlite.ts`
and `schema.pg.ts`. The file changed 65 times in four weeks, mostly to copy a migration's
column into it by hand, and it is used by 50 test files (99 import its seed helpers). A column,
default, constraint or foreign key that differs between the two goes unnoticed, so a test can
pass against a table the server never has.

Swapping it for the real migrations is cheap and safe today. Measured on origin/master
(`ff4214c32`), with the 99 files that import the helper, run as `bun test --isolate` like the
package's `test` script:

| `createTestDb()` builds…                               | suite time         | result                  |
| ------------------------------------------------------ | ------------------ | ----------------------- |
| the 43 hand-written tables (today)                     | 22.6–22.9 s        | 1767 pass               |
| the migrated schema, migrating once per file at import | 28.4–28.7 s (+26%) | 1762 pass, 1 file fails |

The one file that fails (`web-push.test.ts`) creates `push_subscriptions` itself because the
hand-written schema lacks it. No other test depends on a difference.

## What Changes

- `createTestDb()` returns a database built by the server's real migrations (`autoMigrate`),
  with the same signature and return value (`{ db, sqlite, schema }`), still synchronous, still
  one fresh database per call, foreign keys on.
- The migrations run once per test run, not once per file or per call: the migrated database is
  kept as a snapshot keyed by the migration sources and cloned for each call
  (`Database.deserialize`, about 0.1 ms against 1.6 ms for today's hand-written DDL). The
  snapshot is rebuilt when the migration sources change.
- A test checks that the database `createTestDb()` hands out has exactly the schema a fresh
  `autoMigrate` produces, so a stale snapshot fails the suite.
- The 43 hand-written `CREATE TABLE` (and their 9 indexes) are deleted. The seed helpers
  (`seedProject`, `seedThread`, … `seedRunnerTask`) and `installMemoryDatabase` stay as they are.
- Tests that create, alter or drop a table to make up for the hand-written schema stop doing so
  (`web-push.test.ts`, `thread-workspace-cleanup.test.ts`); a test that drops a table on purpose
  to simulate a failure keeps doing it (`runner-scope-policy-version.test.ts`).
- Done in two steps, each green on its own: first `createTestDb()` switches to the migrated
  snapshot with the hand-written tables still in the file; then they are deleted.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This changes test infrastructure only; no behaviour of the product changes
(`skip_specs: true`).

## Impact

- `packages/server/src/__tests__/helpers/test-db.ts`: `createTestDb()` rewritten, 43 tables
  deleted (about 800 lines).
- A new generator script beside it that migrates an in-memory SQLite database and writes the
  snapshot, run from `createTestDb()` on a cache miss.
- `packages/server/src/__tests__/services/web-push.test.ts`,
  `thread-workspace-cleanup.test.ts`: drop their own DDL.
- A new guard test (snapshot schema = fresh migration schema).
- No production code, no migration, no client change. The ~40 test files that already run
  `installMemoryDatabase()` + `autoMigrate()` on the server's singleton are not touched.
- Test time: the suite of the 99 files is expected to stay at about today's 22–23 s (measured
  again in the tasks, before and after each step).
