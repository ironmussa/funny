# Design

## Context

- `services/factory/` has 86 flat files plus the folder `factory-action-provider/`. The import graph (read on 2026-11-28) already shows groups: the eight `factory-runs-*` files sit behind `factory-runs.ts`, the nine `factory-flow-setup-*` files import only each other and `factory-runner-jobs.ts`, `factory-test-weakening.ts` imports only `@funny/core/github-app`, and the merge queue takes its dependencies through `MergeQueueDeps`.
- The hubs are `factory-watcher.ts` (imports 24 factory files), `factory-flow-runs-provider.ts` (16) and `factory-run-control.ts` (13).
- `fitness:module-boundaries` already enforces "import a module through its index" for `packages/server/src/modules/<name>/`, with `domain` / `application` / `infrastructure` layers. The factory does not have those layers.
- The server imports the factory from 8 files (`trpc/ports/factory*.ts`, `hosts/bun/main.ts`, `routes/threads.ts`), reaching 18 different factory files.
- 75 test files import factory files by path.

## Goals / Non-Goals

**Goals:**

- One folder per responsibility, with one public entry.
- A declared, acyclic table of allowed imports between folders, enforced in lint.
- Leaf folders that could be moved to a package without editing their code.
- No behavior change.

**Non-Goals:**

- Creating a package. Nothing outside the server uses this code today.
- Splitting the engine or the roles. They are grouped, not untangled.
- Moving the factory to `modules/` with `domain` / `application` / `infrastructure` layers.
- Renaming files, functions or types.
- Changing the runtime side (`runtime/services/regression-proof.ts`).

## Decisions

### D1. Folders inside `services/factory/`, not a package and not `modules/`

A package needs its own `package.json`, exports and an isolation rule, and pays for them only when a second consumer exists. `modules/<name>/` demands the three-layer layout, which would turn a move into a rewrite. Folders with an index and an import table give the separation now; a folder whose table entry lists no server import can be moved to a package later as it is.

### D2. The modules

| Module        | Responsibility                                                   | Files today (`factory-` prefix omitted)                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-guard`  | What a pull request does to the tests, and its risk class        | `test-weakening`, `risk`                                                                                                                                                                            |
| `github`      | The factory's reads and writes on GitHub                         | `github`, `github-retry`, `pull-requests`, `repo-reads`, `branch-reads`, `issue-text`, `blocked-ci`, `ci-actions`                                                                                   |
| `runs`        | The stored state of a run                                        | `runs`, `runs-model`, `runs-reads`, `runs-writes`, `runs-queue`, `runs-parked`, `runs-spec`, `runs-approvals`, `step-timings`, `thread-stage`                                                       |
| `runner-jobs` | Starting a job on the enabler's runner and reading its result    | `runner-jobs`, `step-runner`                                                                                                                                                                        |
| `flow`        | Loading and validating a flow definition                         | `flow`, `flow-validation`, `step-options`                                                                                                                                                           |
| `flow-setup`  | Guided flow setup                                                | the nine `flow-setup-*` files                                                                                                                                                                       |
| `landing`     | Testing pull requests together and merging them as tested        | `merge-queue`, `batch-leader`, `batch-leader-steps`, `batches`, `merge-lane`                                                                                                                        |
| `proof`       | The regression proof of a pull request's head                    | `proof-runner`                                                                                                                                                                                      |
| `lanes`       | Integration lanes: store, sync, conflicts, finish                | `lanes`, `lane-sync`, `lane-conflicts`, `lane-finish`                                                                                                                                               |
| `settings`    | A factory's settings and readiness                               | `settings`, `readiness`, `triggers`                                                                                                                                                                 |
| `roles`       | The agent roles: triage, review, sentinel, spec                  | `triage`, `review`, `sentinel`, `spec`, `spec-control`, `spec-host`, `role-results`, `incidents`                                                                                                    |
| `engine`      | Moving a run through its flow, and the controls a person applies | `watcher*`, `flow-runs*`, `factory-action-provider/`, `queue*`, `merge-batch`, `run-control`, `thread-*` (except `thread-stage`), `approval-*`, `agent-tools`, `early-*`, `integrate`, and the rest |

A file not listed goes to `engine` unless task 1.1 finds it has no engine import; the task records the final placement of every file.

### D3. Allowed imports

Each module may import the modules on its row, and nothing else of the factory:

| Module        | May import                                | Database layer         |
| ------------- | ----------------------------------------- | ---------------------- |
| `test-guard`  | none                                      | no                     |
| `github`      | none                                      | no                     |
| `runs`        | none                                      | yes                    |
| `runner-jobs` | none                                      | no                     |
| `flow`        | `github`                                  | no                     |
| `flow-setup`  | `flow`, `runner-jobs`                     | yes                    |
| `landing`     | `github`                                  | only its store adapter |
| `proof`       | `github`, `runner-jobs`                   | no                     |
| `lanes`       | `github`, `runner-jobs`                   | yes                    |
| `settings`    | `github`, `runs`, `lanes`, `flow`         | yes                    |
| `roles`       | every module above, and `engine` (see D6) | yes                    |
| `engine`      | every module                              | yes                    |

A type-only import counts. A boundary that only types cross today still couples the two folders, and it is what would break first when a folder moves.

### D4. The cuts

Five imports cross the table today. Each is removed by moving a declaration, not by changing behavior:

1. **`landing` and the database.** `factory-batches.ts` holds both the batch types and the drizzle repository. The types and the `FactoryBatchesRepository` interface stay with the queue; the drizzle implementation becomes the module's one declared store adapter (`landing/store/`), the only file of `landing` allowed the database layer.
2. **`proof` and `runs`.** `factory-proof-runner.ts` imports the type `RegressionProofRecord` from `factory-runs.ts`, which is an alias of the contract's `FactoryRegressionProof` (`@funny/shared/contracts/factory`). `proof` imports the contract type itself; nothing moves and `runs` keeps its alias.
3. **`github` and `settings`.** `factory-github.ts` imports `factoryBaseBranchOf` from `factory-settings.ts`, a read of one settings column. `createFactoryGithub` takes it as a parameter (`baseBranchOf`) and the host passes the settings function in.
4. **`lanes` and `settings`.** `factory-lane-finish.ts` imports `factoryLaneFinishBranchOf`, `openRunsOfLane`, `ownLane` and `requestLaneSync` from `factory-settings.ts`, while `factory-settings.ts` imports the lanes repository and `LANE_SYNC_TRANSITIONS`. Moving the helpers to `lanes` is not a move: they check project access, read the settings table and fail with `FactorySettingsError`. What a member does with a lane (own lane, request a sync, remove, finish) lives with the settings today, so `factory-lane-finish.ts` goes to `settings`, and `lanes` keeps the store, the sync and the conflicts. `settings` imports `lanes`, one direction only. Separating the member's lane operations from the settings is a follow-up.
5. **`runs` and the browser.** `factory-runs-writes.ts` calls `syncRunThreadStages` (`factory-thread-stage.ts`), which relays to the browser. `thread-stage` moves into `runs` with its file, so the import stays inside the module. This keeps the write and its stage sync in one transaction, as now.

If a cut turns out to need a behavior change, that module keeps the import as a named exception in the table (file, import, reason) and the cut becomes a follow-up. The table then shows every remaining exception in one place.

### D5. A separate check, `fitness:factory-modules`

`scripts/fitness/check-factory-modules.ts`, in `bun run lint`, with the table of D3 as data and a test file for its rules (`check-factory-modules.test.ts`), which the lint entry runs first. Extending `check-module-boundaries.ts` was rejected: its rules are about the three layers of `modules/`, and the factory's rule is a dependency table. It shares `walk-sources.ts` and the import scanner (`imports-of.ts`).

The check also fails on a source file directly in `services/factory/` and on a folder missing from the table, so the structure cannot erode by addition.

### D6. `roles` and `engine` are grouped, not separated

`factory-triage.ts`, `factory-review.ts`, `factory-sentinel.ts` and `factory-spec.ts` import `factory-action-provider`, `factory-thread-waits.ts` and `factory-flow-runs-support.ts`, and the engine imports them back. Breaking that cycle means deciding how a role asks for a thread and waits for it, which is a design of its own. In this change the table allows `roles` ↔ `engine` as its one declared cycle, listed as an exception. The two modules import each other's files directly, not through the indexes: an index on a cycle loads both modules whole to resolve one name, which turns today's file-level cycles into a larger one at load time. The rest of the server still reaches both through their indexes. A later change can replace it with a port.

### D7. File names stay; tests stay where they are

Files keep their `factory-` names. A rename on top of a move makes `git log --follow` and open branches harder to reconcile, and the docs name files by basename. Tests stay under `__tests__/` and are exempt from the entry rule, as in `fitness:module-boundaries`: they exercise internals.

### D8. An index exports what is used, not everything

Each `index.ts` re-exports only the names that code outside the module imports today. `export *` is not used. The index is then the list of what a future package would have to publish, and `fallow dead-code` keeps it honest.

### D9. Order of the moves

Each step is one commit that passes `bun run lint` and `bun run typecheck`, with the check's table growing as folders appear (a file still at the root is allowed until the last step, behind a temporary `LEGACY_ROOT` list that only shrinks):

1. The check, with an empty table and every file in `LEGACY_ROOT`.
2. `test-guard`, `runner-jobs`, `flow-setup`, `runs`: closed groups, moves only.
3. `github` (cut 3), `flow`.
4. `lanes` (cut 4), `settings`.
5. `landing` (cut 1), `proof` (cut 2).
6. `roles`, `engine`; `LEGACY_ROOT` is removed and a root-level file fails.
7. Docs and the open change `factory-affected-tests`.

Leaves go first because each one removes files from the root without touching the hubs; the hubs move last, once every path they import is final.

## Risks / Trade-offs

- **Conflicts with open factory branches** → Small steps in the order of D9, and each step is announced; git follows the moves since file names and contents stay.
- **An index creates an import cycle at load time** (A's index → file → B's index → file → A's index) → The table is acyclic except for D6, and `fitness:circular` (`check-circular.ts`) already runs in lint; inside the `roles` ↔ `engine` exception, files keep importing each other directly through the two indexes only where they do today.
- **Barrel files slow the type checker or pull side effects** → D8 keeps each index to used names; a module with a file that has import-time side effects is noted in task 1.1 and its index does not re-export it.
- **A cut hides a behavior change** → Each cut has its own commit and the existing tests of the touched files must pass unchanged, except for import paths; D4 says what to do when one does not.
- **The exception list becomes permanent** → The check prints the number of exceptions on every run, and the spec forbids adding one without editing the table.

## Migration Plan

No deploy step: the server bundle is the same code at other paths. Rollback is `git revert` of the step. `factory-affected-tests` is implemented after step 5, on `proof/`.

## Resolved Questions

- `readiness` goes to `settings`: it imports only `github`, and it describes whether a factory is ready, as the settings screen shows it.
- `factory-agent-tools.ts` stays in `engine` for now: it imports `approval-requests`, which is the engine's. It can become its own module when the approvals are separated.
- `factory-flow-setup-live.ts` goes to `engine`, not `flow-setup`: it wires the setup to `settings` and the watcher. The other eight `flow-setup-*` files are the closed group.
- The table also lists, per module, the server services it may import (`services` in `MODULES`), since those are what a package would need injected.
- The placement of every file is the `LEGACY_ROOT` table of `scripts/fitness/check-factory-modules.ts`. `--report` on the unmoved tree lists exactly the imports of D4 (cuts 1 to 4; cut 5 stays inside `runs`).
