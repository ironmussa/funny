# Tasks

## 1. The `admission` module (D1)

- [x] 1.1 Add `services/factory/admission/` with `index.ts`, declare `admission: { imports: ['runs', 'roles'], db: false, services: [] }` in `MODULES` and list `admission` in `engine`'s imports; verify `bun run fitness:factory-modules` (or `bun run lint`) passes
- [x] 1.2 Move `engine/factory-dependencies.ts` into `admission/`, and `stackTarget`, `pathsHeld`, `delegatedWork` and `MAX_ATTEMPTS` out of `engine/factory-watcher-admission.ts` into `admission/` (exported from its index); repoint `factory-parent-close.ts`, `factory-watcher.ts`'s re-export and the tests; verify `factory-dependencies.test.ts`, `factory-stacking.test.ts` and `factory-watcher.test.ts` pass untouched apart from import paths

## 2. Step 1: the decision, the watcher calling it (D2–D6)

- [x] 2.1 Add `admissionPass` (today's `admissionContext` without the caches and the reader, `now` as an input) and the `AdmissionFacts` / `AdmissionNeed` / `QueuedRunVerdict` types; verify with `factory-admission.test.ts` cases for the latest run per issue, delegated and queued issues, and the approval hold set only with `holdPathsAwaitingApproval`
- [x] 2.2 Add `decideQueuedRun` covering the trigger run, proof-ready, issue, base, incident, blockers (with the other-branch merges and the cycle walk), stacking and the paths overlap, asking for facts in today's order; verify with a table test per verdict listed in D9 and one test pinning the order of needs for a lane issue with a blocker on another branch
- [x] 2.3 Add `planAdmissionRound` (queue order, at most `slots` starts, `rest`); verify with tests for a round that fills its slots, one that runs out of queue, and waiting runs not counting against the slots
- [x] 2.4 Add `labelledQueueChanges` and `mayQueueAgain`; verify with a table test for manual mode, a full listing page, the on-hold label, an issue already queued, a lost label and `MAX_ATTEMPTS`
- [x] 2.5 Make `engine/factory-watcher-admission.ts` read the needed facts into `AdmissionFacts` (`baseFor` / lane creation and `mergeIsIn` / `readMergeCommit` unchanged as readers), apply the verdicts in order (wait reason when changed, drop, factory blocker, `runs.admit`, stop at `NO_FREE_SLOT`) and run rounds as today; make `syncLabelledQueue` use D6; delete the decision code left in it; verify `factory-watcher.test.ts`, `factory-queue` and `factory-stacking` tests pass with no test changed
- [x] 2.6 Update `openwiki/architecture/issue-factory.md` (where admission is decided, the `admission` module) and the factory modules list in `CLAUDE.md`; commit step 1; verify `bun run lint`, `bun run typecheck` and the server factory test suites

## 3. Step 2: no module state (D7)

- [x] 3.1 Add `FactoryWatcherContext` and `createFactoryWatcher(deps)` owning `deps`, `runs`, `flows`, `proofs`, `blockedReasons`, `jobs`, `busy` and `reproving`; keep `startFactoryWatcher` / `stopFactoryWatcher` over one private `current` instance; verify `factory-watcher.test.ts` passes untouched
- [x] 3.2 Pass the context to `admitWork`, `factory-watcher-parked.ts`, `closeSupersededFor`, `reportBlocked` and the other readers of the exported state; delete the exported `let`s, `setWatcherState` and the `!deps` / `runs!` guards; verify `rg "setWatcherState|export let" packages/server/src/services/factory/engine` finds nothing, and the watcher suite passes

## 4. Step 2: run control's engine (D8)

- [x] 4.1 Add the `FactoryEngine` interface and `processFactoryEngine` (forwarding to the current watcher, `null` / no-op when none runs); verify with a test that a stopped watcher's engine answers `null` for the GitHub port and the runner ports
- [x] 4.2 Make `createFactoryRunControl({ runs, engine })`, `releaseStoppedIssue` and `onFactoryThreadTerminal` take the engine (default `processFactoryEngine`) and replace the accessor calls; update `main.ts`, `trpc/ports/factory.ts` and `factory-queue.ts`; delete the accessor functions of `factory-watcher.ts` nothing calls; verify `bun run typecheck` and the watcher's operator-control tests pass
- [x] 4.3 Add run control tests with a fake engine and no watcher (hold relabels the issue, release relabels back, stop stops the flow, a stopped watcher leaves the issue's labels alone); verify they pass without `startFactoryWatcher`

## 5. Step 2: the tests move (D9)

- [ ] 5.1 Check each candidate watcher test of D9 against decision 11, move those that qualify to `factory-admission.test.ts` as table cases and delete them from `factory-watcher.test.ts`, keeping one watcher wiring test per verdict kind (start, wait, drop, skip); verify both suites pass and the commit message lists the moved pairs and the candidates kept, with why
- [ ] 5.2 Update `openwiki/architecture/issue-factory.md` (the watcher instance, run control's engine) and commit step 2; verify `bun run lint`, `bun run typecheck`, the server factory test suites and `bunx fallow audit`
