# Tasks

## 1. The role runner (D1–D4, D6, D7) — step 1

- [x] 1.1 Create `services/factory/role-runner/` with its `index.ts` and add `'role-runner': { imports: [], db: false, services: [] }` to `MODULES`, plus `role-runner` in `roles.imports` and `engine.imports`; verify `bun run lint` (`fitness:factory-modules`) passes
- [x] 1.2 Move `roles/factory-role-results.ts` to `role-runner/role-results.ts` (with `READ_ONLY_SHELL_RULE`), its `ThreadOutcome` / `WaitAfter` imports replaced by the runner's `RoleThreadEnd` / `RoleWaitAfter`; re-export it from `roles/` for the roles not yet moved; verify `factory-role-results.test.ts` passes with only its import path changed
- [x] 1.3 Add `role-runner/role-identity.ts` (`roleThreadPrefix`, `roleThreadTitle`, `roleOfThreadTitle`); verify with a table test pinning the four titles to today's literals, the 200-character cut and the parse of each back to its role
- [x] 1.4 Add the launch body builder (`RoleLaunchBody` with `readOnly: true` as a literal, `REVIEWER_DISALLOWED_TOOLS` moved here and re-exported from `roles/factory-review.ts`); verify with a test that the body equals `readOnlyRoleLaunch`'s for a triage and a review request, and the sentinel's hand-written body for a sentinel request
- [x] 1.5 Add the port `RoleThreads`, `createRoleRunner` (`run`, `start`, `poll`, `read`, `askingAgain`, `release`, `abandon`) and the fake adapter in `role-runner/testing.ts`; verify with `role-runner.test.ts` on the fake: launch vs adopt (and `except`), each `RoleAnswer` kind, one re-emit then `no-answer`, no re-emit when `reemit: false`, release only after `settle`, `abandonWhenStopped`, `isCurrent` false at each checkpoint, `relaunchAdoptedWithoutAnswer`, and `poll`'s four states
- [x] 1.6 Add `engine/factory-role-threads.ts` with the sentinel's runner adapter (enabler's `launchFor`, stored thread status, `lastThreadMessage`, a `release` doing `finishRoleThreadStage` then `cleanupFactoryWorktrees` with `keepUnsaved`); verify `bun check -p packages/server/tsconfig.json`

## 2. The sentinel on the role runner (D3, D5) — step 1

- [x] 2.1 Make `createFactorySentinel` take a `RoleRunner` instead of `launch` / `threadStatus` / `finalMessage` / `retire` / `mode`: `investigate` uses `start`, `collect` uses `poll` (`reemit: false`) and `release`; `notify` returns `Promise<number | void>`, so `factory-sentinel.ts` imports nothing from `engine`; verify every case of `factory-sentinel.test.ts` passes on the fake adapter with its assertions unchanged (launch body, escalations, revert, retire after the answer)
- [x] 2.2 Wire the watcher's sentinel through the adapter of 1.6; verify the sentinel cases of `factory-watcher.test.ts` pass unchanged
- [x] 2.3 Update `openwiki/architecture/issue-factory.md` (the role runner, its port and adapters, the sentinel on it) and commit step 1 with the measured counts (`roles → engine` 16 → 13); verify `bun run lint`, `bun run typecheck` and the server factory test suites

## 3. Triage and review on the role runner (D3, D5, D7) — step 2

- [x] 3.1 Extend `engine/factory-role-threads.ts` with the run's adapter (run `launch`, `findLaunchedThread(…, true)`, `roleThreadWait`, continuation follow-up, `stopThreads`, `cleanupRoleThread`, `recordRoleThread`) and build one role runner per role in `engine/factory-action-provider/roles.ts`; verify `bun check -p packages/server/tsconfig.json`
- [x] 3.2 Move triage onto `run` (adopt `except` the superseded thread, no relaunch, no abandon; `settle` = `actOn`; `no-answer` / `ended` = `degrade`); drop the lifecycle members from `FactoryTriageDeps` and its `engine` imports; verify `factory-triage.test.ts` passes on the fake adapter with its assertions unchanged, and the triage cases of `factory-roles-provider.test.ts` pass untouched
- [x] 3.3 Move review onto `run` (adopt, relaunch once, abandon when stopped, `isCurrent` = not discarded; the refined schema per commit; `settle` = `keep`), keeping the slot, early review and head-change loop in the reviewer; drop the lifecycle members from `FactoryReviewerDeps`; verify `factory-roles-provider.test.ts` (discarded reviews, re-emit, adopted thread without a verdict, stopped run) passes untouched
- [x] 3.4 Move `IntegrationScope` into `roles/factory-review.ts` and import it from `roles/index.ts` in `engine/factory-integrate.ts`; verify `bun check -p packages/server/tsconfig.json`

## 4. The spec writer on the role runner (D2, D3) — step 2

- [x] 4.1 Move `roles/factory-spec-host.ts` into `engine/factory-role-threads.ts` as the spec writer's adapter, with `FactorySpecHost` keeping only what the spec decides with (`runs`, `target`, `issueText`, `notify`) plus a `RoleRunner`; verify `factory-spec.test.ts` and `factory-spec-transitions.test.ts` pass on the fake adapter with their assertions unchanged
- [x] 4.2 `startSpecWriter` uses `start(request, since)`; `onFactorySpecTurn` uses `askingAgain` and `read`; release on leaving `needs_spec` uses `release`; `notify` returns `Promise<number | void>`; verify the spec cases of `factory-watcher.test.ts` pass unchanged
- [x] 4.3 Move `FactoryRunControlError` to `runs/` (re-exported from `engine/factory-run-control.ts`); verify `factory-spec-control.ts` imports nothing from `engine` and `bun check` passes

## 5. One title builder and no exception (D6, D8) — step 2

- [x] 5.1 Delete `readOnlyRoleLaunch`, `launchedThread`, `releaseRoleWorkspace`, the role title literals and the `roles/` re-export of the parser; verify `rg "\[Factory (triage|review|spec|sentinel)\]" packages/server/src` matches only `role-runner/role-identity.ts`
- [x] 5.2 Make `factory-watcher.test.ts` and `factory-queue.test.ts` dispatch with `roleOfThreadTitle` instead of literal prefixes (keep the literals in the backfill migration test, which tests stored data); verify both suites pass
- [x] 5.3 Export from `roles/index.ts` every name `engine` imports and change those 18 imports to the index; remove `engine` from `roles.imports` and the `roles ↔ engine` entry from `EXCEPTIONS`; verify `bun run lint` passes and that `rg "from '\.\./(\.\./)?engine/" packages/server/src/services/factory/roles` finds nothing
- [x] 5.4 Add a `check-factory-modules` test that the table declares no exception and `roles` does not list `engine`; verify it fails if either is added back
- [x] 5.5 Update `openwiki/architecture/issue-factory.md` and the factory modules paragraph of `CLAUDE.md` (no declared exception; roles run on the role runner) and commit step 2 with the measured counts and the line delta of `roles/`; verify `bun run lint`, `bun run typecheck`, `bun run typecheck:proofs` and the server factory test suites
