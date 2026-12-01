# Tasks

## 1. The settlement decision, from the trace (D1, D2, D5 step 1)

- [x] 1.1 Add `engine/factory-run-settlement.ts` with `SettleFacts`, `Settlement` and the pure `settlementOf`; verify with a table test `factory-run-settlement.test.ts`, one row per line of D2
- [x] 1.2 Make `settle` / `settleFailed` build the facts from the trace (state synthesised as in D2), ask `settlementOf` and perform the named outcome, logging its kind; verify the existing watcher and flow-run tests pass untouched
- [x] 1.3 Verify `bun run lint` (`fitness:factory-modules`) and `bun run typecheck`, then commit step 1

## 2. Facts from the stored run (D3, D4, D5 step 2)

- [ ] 2.1 Read the run once at the end of the flow and build the facts from it; on a read error write nothing and log (decision 5); verify with table rows for `stopped`, `merged` and `on_hold`, and a wiring test for an unreadable run
- [ ] 2.2 Reduce `FlowTrace` to `step` and `traceRecorded` to the agent-thread answer; remove `trace.held = true` from `holdForPaths`; verify the existing tests pass
- [ ] 2.3 Add the wiring test of the spec's first scenario (a refused triage hold does not leave the run unsettled); verify it fails before 2.1 and passes after
- [ ] 2.4 Update `openwiki/architecture/issue-factory.md` and the module comment of `factory-flow-runs.ts`; verify `bun run lint`, `bun run typecheck` and the server factory test suites, then commit step 2
