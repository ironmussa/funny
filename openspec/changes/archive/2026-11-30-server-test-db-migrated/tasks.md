# Tasks

Timing command for every measurement below (from `packages/server`, the files that import the
helper, run twice, the second run recorded):

```bash
bun test --isolate --timeout 20000 $(rg -l "helpers/test-db" src | tr '\n' ' ')
```

Baseline on origin/master `ff4214c32`: 99 files, 1767 pass, 22.6–22.9 s.

| Measurement                                         | Result                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| Step 1, `FUNNY_TEST_DB=handwritten`                 | 22.96 s (5 web-push tests fail: 1.5 removed the table they created) |
| Step 1, migrated, cold (snapshot directory deleted) | 23.30 s, 1767 pass                                                  |
| Step 1, migrated, warm                              | 22.63 s, 1767 pass                                                  |
| Step 2, migrated, warm                              | 23.19–23.36 s, 1767 pass                                            |

## 1. createTestDb() on the migrated schema, nothing deleted (D1–D5)

- [x] 1.1 Add the generator script `__tests__/helpers/test-db-template.ts` (D2): migrate an in-memory SQLite database as the server's `db`, write `sqlite.serialize()` to the given path through a temp file and `rename`, remove the other snapshots in the directory; verify by running it by hand and opening the file with `bun:sqlite` (70 tables)
- [x] 1.2 Compute the snapshot key and path (D3) and build it with `Bun.spawnSync` on a miss, `DATABASE_URL` removed from the child's environment, failing with the child's stderr; verify that a second call in the same run does not spawn, and that touching `db/migrate.ts` changes the key
- [x] 1.3 Make `createTestDb()` deserialize the snapshot (read once per file), set `PRAGMA foreign_keys = ON`, and return `{ db, sqlite, schema }` as today; move the hand-written DDL unchanged into a private function used only when `FUNNY_TEST_DB=handwritten` (D5); verify `bun check -p packages/server/tsconfig.json`
- [x] 1.4 Add the guard test `__tests__/helpers/test-db.test.ts` (D4): `sqlite_master` of `createTestDb()` equals a fresh in-process `autoMigrate`, foreign keys on, two calls independent; verify it fails when the snapshot file is replaced by one with a table missing, with a message naming the directory to delete
- [x] 1.5 Drop `CREATE TABLE push_subscriptions` from `web-push.test.ts` and adjust its inserts to the migrated table if needed (D6); verify the file passes
- [x] 1.6 Measure with the timing command: with `FUNNY_TEST_DB=handwritten` (must match the baseline) and without it, on a warm snapshot and on a cold one (snapshot directory deleted); record the three numbers here; if the warm run is more than 1 s slower than the handwritten one, stop and revisit D1 before going on
- [x] 1.7 Verify `bun run lint`, `bun run typecheck` and the full server suite (`bun test --isolate --timeout 20000` in `packages/server`); commit step 1

## 2. Delete the hand-written tables (D5, D6)

- [x] 2.1 Delete the private hand-written DDL function and the `FUNNY_TEST_DB` switch from `test-db.ts`, keeping every seed helper and `installMemoryDatabase` unchanged; verify the file has no `CREATE TABLE` left
- [x] 2.2 Drop `CREATE TABLE IF NOT EXISTS stage_history` from `thread-workspace-cleanup.test.ts`; keep the `DROP TABLE runner_policy_version` in `runner-scope-policy-version.test.ts` (D6); verify both files pass
- [x] 2.3 Run the full server suite and fix every test that fails because it relied on a difference of the hand-written schema, in the test, never by adding DDL back; list each fix and what the difference was in the commit message
- [x] 2.4 Measure with the timing command (warm) and record it here next to the step 1 numbers
- [x] 2.5 Update the header comment of `test-db.ts` (where the schema comes from, how to rebuild the snapshot) and the testing section of `openwiki/` that describes the server test database, if any; verify `bun run lint`, `bun run typecheck` and the full server suite; commit step 2
