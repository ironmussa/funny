# Tasks

## 1. Inventory and check

- [x] 1.1 List every file of `services/factory/` with its module, its factory imports and whether it has import-time side effects; settle the two open questions of the design (`readiness`, `agent-tools`) and record the final placement in design.md D2
- [x] 1.2 Write `scripts/fitness/check-factory-modules.ts`: the module table (allowed imports, database flag, named exceptions), the entry rule, the table rule (type-only imports included), the database rule, cycle detection on the table, and `LEGACY_ROOT`
- [x] 1.3 Add `--self-test` fixtures for each rule (allowed and forbidden) and a test file `scripts/fitness/check-factory-modules.test.ts`
- [x] 1.4 Add `fitness:factory-modules` to `package.json` and to `lint`; start with every file in `LEGACY_ROOT`
- [x] 1.5 Check which other fitness scripts and docs name factory files by path (`check-status-writers.ts`, `check-file-size.ts`, `check-file-growth.ts`, fallow config) and list what each move must update

## 2. Closed groups (moves only)

- [x] 2.1 Move `test-guard` (`factory-test-weakening.ts`, `factory-risk.ts`), add its `index.ts`, update importers and tests
- [x] 2.2 Move `runner-jobs` (`factory-runner-jobs.ts`, `factory-step-runner.ts`), add its index, update importers and tests
- [x] 2.3 Move `flow-setup` (the `factory-flow-setup-*` files except `factory-flow-setup-live.ts`), add its index, update importers and tests
- [x] 2.4 Move `runs` (the `factory-runs*` files, `factory-step-timings.ts`, `factory-thread-stage.ts`), add its index, update importers and tests
- [x] 2.5 Run `bun run lint`, `bun run typecheck` and the factory test suites; commit

## 3. GitHub and flow

- [x] 3.1 Move `github` (eight files), add its index, update importers and tests
- [x] 3.2 Cut `github` → `settings`: read `factoryBaseBranchOf` and either pass the base branch in from the caller or move the function to `github`
- [x] 3.3 Move `flow` (`factory-flow.ts`, `factory-flow-validation.ts`, `factory-step-options.ts`), add its index, update importers and tests
- [x] 3.4 Run lint, typecheck and the factory test suites; commit

## 4. Lanes and settings

- [ ] 4.1 Move the lane helpers (`factoryLaneFinishBranchOf`, `openRunsOfLane`, `ownLane`, `requestLaneSync`) out of `factory-settings.ts` into `lanes`, keeping their tests green without changes other than imports
- [ ] 4.2 Move `lanes` (four files), add its index, update importers and tests
- [ ] 4.3 Move `settings` (`factory-settings.ts`, `factory-readiness.ts`, `factory-triggers.ts`, as settled in 1.1), add its index, update importers and tests
- [ ] 4.4 Run lint, typecheck and the factory test suites; commit

## 5. Landing and proof

- [ ] 5.1 Split `factory-batches.ts`: the batch types and the `FactoryBatchesRepository` interface stay with the queue; the drizzle implementation moves to `landing/store/`, the module's declared store adapter
- [ ] 5.2 Move `landing` (`factory-merge-queue.ts`, `factory-batch-leader.ts`, `factory-batch-leader-steps.ts`, `factory-merge-lane.ts`, the batch files), add its index, update importers and tests
- [ ] 5.3 Move the type `RegressionProofRecord` to `proof`; `runs` validates the stored JSON without importing it
- [ ] 5.4 Move `proof` (`factory-proof-runner.ts`), add its index, update importers and tests
- [ ] 5.5 Run lint, typecheck and the factory test suites; commit

## 6. Roles and engine

- [ ] 6.1 Move `roles`, add its index, update importers and tests
- [ ] 6.2 Move `engine` (the remaining files and `factory-action-provider/`), add its index, update importers and tests
- [ ] 6.3 Declare the `roles` ↔ `engine` exception in the table with its reason; remove `LEGACY_ROOT` so a root-level source file fails
- [ ] 6.4 Update the eight server importers (`trpc/ports/factory*.ts`, `hosts/bun/main.ts`, `routes/threads.ts`) to module indexes
- [ ] 6.5 Run `fallow dead-code` on the indexes and drop exports nothing uses

## 7. Docs and follow-ups

- [ ] 7.1 Update the factory paths in `CLAUDE.md`, `openwiki/architecture/issue-factory.md` and `docs/architecture/`, and add the module table and the rule ("add a file to a module, import through its index") to the factory section of `CLAUDE.md`
- [ ] 7.2 Update the paths in the open change `factory-affected-tests` so it targets `proof/`
- [ ] 7.3 Run `bun run lint`, `bun run typecheck`, the full server test suite and `bunx fallow audit`
