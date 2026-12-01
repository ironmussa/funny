# Design

## Decisiones a confirmar

Tomadas sin preguntar; cada una remite a la decisión que la explica.

1. **Migrar una vez por corrida y clonar, no migrar por archivo (D1).** _Confirmada (2026-11-30)._ Migrar al importar el
   helper es lo más simple, pero con `--isolate` cada uno de los 99 archivos que lo importan lo
   paga (~60–80 ms): medido, la suite pasa de 22,7 s a 28,7 s (+26 %). Se guarda la base migrada
   como snapshot en disco y cada `createTestDb()` la clona (~0,1 ms).
2. **El snapshot se genera en un subproceso sincrónico (`Bun.spawnSync`) (D2)**, para que
   `createTestDb()` siga siendo sincrónica y no cambie ninguna de las 56 llamadas (varias son de
   nivel superior: `const testDb = createTestDb();`).
3. **Ubicación y clave (D3):** `os.tmpdir()/funny-server-test-db/<clave>.sqlite`, con clave =
   SHA-256 de `packages/server/src/db/migrate.ts`, `packages/shared/src/db/migrate.ts`, el script
   generador y `Bun.version`. Escritura atómica (archivo temporal + `rename`) y se borran los
   snapshots viejos del directorio al escribir uno nuevo.
4. **Un test guardián compara el esquema clonado con una migración fresca (D4)**: cubre lo que la
   clave no ve (por ejemplo, una migración que llama código de otro archivo).
5. **Paso 1 conserva el DDL a mano detrás de `FUNNY_TEST_DB=handwritten` (D5)**, solo para medir
   antes y después en el mismo árbol; el paso 2 lo borra junto con el interruptor.
6. **`web-push.test.ts` se arregla en el paso 1, no en el 2 (D6)**: con el esquema real falla al
   crear `push_subscriptions`, y el paso 1 tiene que quedar verde.
7. **Sin spec:** `skip_specs: true`, porque no cambia ningún comportamiento del producto.
8. **Fuera de alcance:** los ~40 archivos que usan `installMemoryDatabase()` + `autoMigrate()`
   sobre el singleton del servidor (ver Open Questions), y un chequeo fitness contra
   `CREATE TABLE` en tests.
9. Los artefactos van en inglés, como el resto de `openspec/`; solo esta sección en español.

## Context

See proposal.md for the motivation and the measurements. The current shape:

- `createTestDb()` is synchronous: `new Database(':memory:')`, `PRAGMA foreign_keys = ON`, 43
  `CREATE TABLE` + 9 indexes, and returns `{ db: drizzle(sqlite, { schema }), sqlite, schema }`.
  It is called 56 times in 50 files, in `beforeEach`, at the top level of a file, or several
  times in one test (`factory-merge-batch.test.ts`).
- `autoMigrate()` (`packages/server/src/db/migrate.ts`) is asynchronous and runs the 152
  migrations against the server's `db`, a proxy over the installed provider or the one
  `runWithDatabase(provider, work)` scopes to an async context. On `:memory:` it takes 60–80 ms
  and builds 70 tables (the hand-written file has 43).
- The package's `test` script is `bun test --isolate`: every file gets fresh module instances,
  so a value computed when a module loads is computed again for each file.
- `bun:sqlite` copies a database in memory with `db.serialize()` / `Database.deserialize(bytes)`;
  100 copies of the migrated database (1 MB) take 9 ms. `PRAGMA foreign_keys` is per connection
  and comes back off, so it is set again on each copy.
- Three files under test touch tables themselves: `web-push.test.ts` creates
  `push_subscriptions` (missing from the hand-written schema), `thread-workspace-cleanup.test.ts`
  creates `stage_history` if it does not exist (it already does), and
  `runner-scope-policy-version.test.ts` drops `runner_policy_version` to simulate a failure.

## Goals / Non-Goals

**Goals:**

- `createTestDb()` hands out the schema the migrations build, with no hand-written copy left.
- Same interface: synchronous, same return value, a fresh database per call.
- The suite of the 99 files that import the helper costs no more than today (22–23 s).

**Non-Goals:**

- The tests that install an in-memory database as the server's singleton
  (`installMemoryDatabase`, `test-app.ts`) and migrate it themselves; they already use the real
  schema.
- The migration tests (`__tests__/db/*-migration.test.ts`), which migrate on purpose.
- Postgres: `createTestDb()` stays SQLite, as today, also when `DATABASE_URL` is set.
- The seed helpers' defaults: they are kept as they are.

## Decisions

### D1. Migrate once per test run, clone per call

`createTestDb()` deserializes a snapshot of a freshly migrated database and turns foreign keys
on. The snapshot is read from disk once per file (module-level cache) and built at most once
per change of the migration sources.

Alternatives:

- **Migrate when the helper loads (top-level `await`)**, measured: +6 s on the 99 files (+26 %),
  because every importer pays, including the 49 that only use seed helpers. Kept as the
  fallback if D2 proves fragile.
- **Make `createTestDb()` asynchronous** and migrate per call or per file: changes all 56 call
  sites, some at the top level of a file, and per call would cost 60–80 ms each.
- **Share one database per file** (`beforeAll`): changes test isolation; tests that rely on an
  empty database per `beforeEach` would see each other's rows.
- **A snapshot committed to git**: a 1 MB binary changing with every migration, and stale the
  moment someone forgets to rebuild it.
- **A `bunfig.toml` preload**: runs for all 281 server test files, and its interaction with
  `--isolate` is not documented.

### D2. A synchronous subprocess builds the snapshot on a miss

`test-db-template.ts` (beside `test-db.ts`) is a script: it initialises an in-memory SQLite
database as the server's `db`, runs `autoMigrate()`, and writes `sqlite.serialize()` to the path
it is given. `createTestDb()` runs it with `Bun.spawnSync([process.execPath, script, path])`
when the snapshot is missing, with `DATABASE_URL` removed from the child's environment so the
dialect is SQLite, and fails with the child's stderr if it exits non-zero. The child's logs
(`Applied 152 migration(s)`) stay out of the test output.

A subprocess keeps the server's `db` singleton of the test process untouched, which some files
install themselves (`web-push.test.ts` calls `setConnection`).

Alternative: migrate in-process inside `runWithDatabase(...)`. Rejected only because it is
asynchronous (D1); the prototype used it and it works.

### D3. The snapshot's key and place

Key: SHA-256 over the contents of `packages/server/src/db/migrate.ts`,
`packages/shared/src/db/migrate.ts`, the generator script, and `Bun.version` (the SQLite file
format comes with Bun). Place: `os.tmpdir()/funny-server-test-db/<key>.sqlite`. The generator
writes `<key>.sqlite.<pid>.tmp` and renames it, so test processes run in parallel (the pre-push
hook) never read half a file; a second writer's rename is harmless. On a successful write the
other `*.sqlite` files in the directory are removed.

Different worktrees and branches get different keys, so they never share a stale snapshot.

### D4. A guard test compares the clone with a fresh migration

`__tests__/helpers/test-db.test.ts`: migrate an in-memory database in-process
(`runWithDatabase` + `autoMigrate`), and compare its `sqlite_master` (`type`, `name`, `sql`,
sorted) with the one of `createTestDb().sqlite`; also check `PRAGMA foreign_keys` is 1 and that
two calls return independent databases. A migration whose result depends on a file outside the
key fails here instead of silently serving an old schema; deleting the snapshot directory fixes
it, and the failure message says so.

### D5. Two steps, each green

- **Step 1**: `createTestDb()` clones the snapshot. The hand-written DDL moves, unchanged, into
  a private function used only when `FUNNY_TEST_DB=handwritten`, so before and after are timed
  in the same tree. `web-push.test.ts` is fixed here (D6).
- **Step 2**: the private function, the switch and the remaining compensating DDL are deleted.

### D6. Tests that made up for the hand-written schema

- `web-push.test.ts`: drop its `CREATE TABLE push_subscriptions` (step 1); the migrated table
  has more columns, so check its inserts still satisfy the `NOT NULL` ones.
- `thread-workspace-cleanup.test.ts`: drop its `CREATE TABLE IF NOT EXISTS stage_history`
  (step 2; it is a no-op today).
- `runner-scope-policy-version.test.ts`: keep `DROP TABLE runner_policy_version`; it simulates a
  failure, it does not compensate.

Any other test that breaks in step 2 is fixed in the test (it asserted something the real
schema does not have), never by adding DDL back.

## Risks / Trade-offs

- [A temp directory that is not writable (a locked-down CI)] → the error names the directory;
  the D1 fallback (migrate at load) is one function away. Not seen on the runners used today.
- [A stale snapshot when a migration reads another file] → D4 fails the suite and says to delete
  the directory.
- [Tests now see foreign keys and `NOT NULL` columns the hand-written tables lacked] → the
  prototype run showed none besides `web-push.test.ts`; step 2 re-runs every file.
- [The first run after a migration change pays ~0.5 s for the subprocess] → once per change, not
  per file.
- [Snapshots of other branches pile up in the temp directory] → each write removes the others;
  at worst a few 1 MB files.

## Migration Plan

Test-only. Rollback is reverting the two commits. Timings are recorded in the tasks (before,
after step 1, after step 2) with the command of the proposal's table.

## Open Questions

- Should `installMemoryDatabase()` + `autoMigrate()` (about 40 files, 60–80 ms each) also start
  from the snapshot? It would save about 3 s more, but they install the database as the server's
  singleton and some migration tests need a partial migration. A follow-up, after this lands.
