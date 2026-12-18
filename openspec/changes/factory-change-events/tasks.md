# Tasks: factory change events

Prerequisite: the branch `funny/hicimos-varios-cambios-al-factory-quiero-QSD3Gd` (gates,
findings, run wakes) and `factory.runsSince` are on master.

## 1. The notices module

- [ ] 1.1 Create `services/factory/notices/` with `noticeFactoryChange({ factoryId, runId?, kind })` and `onFactoryChange(listener)` (synchronous, never throws, a listener's error is logged and does not reach the writer); verify with a unit test that a notice reaches every listener and a throwing listener does not stop the others or the caller.
- [ ] 1.2 Add `notices` to `MODULES` in `scripts/fitness/check-factory-modules.ts` (`imports: []`, `db: false`, `services: []`) and to the imports of `runs`, `gates` and `engine`; verify with `bun run lint` (`fitness:factory-modules` passes) and update the module list in CLAUDE.md's factory modules paragraph.

## 2. Writers emit notices

- [ ] 2.1 In `runs/`, emit `kind: 'run'` from every method that writes `factory_runs` (state, step, wait, steps, cost, pull request, queue order, spec), only when the write changed rows; verify with a table-driven test over those methods against the test database (`createTestDb`) with a recording listener: each successful write emits one notice with its run and factory, a compare-and-set that matched nothing emits none.
- [ ] 2.2 Emit `kind: 'finding'` from the findings repository (`factory-run-findings.ts`) on record and on issue link, and `kind: 'approval'` from `factory-runs-approvals.ts` and `engine/factory-approval-requests.ts`; verify by adding their methods to the 2.1 table.
- [ ] 2.3 Emit `kind: 'gate'` from `gates/factory-gates.ts` on open and on answer; verify by adding its methods to the 2.1 table.
- [ ] 2.4 Add a fitness rule (in `check-factory-modules.ts` or its own script, run by `bun run lint`) that fails on an `.update(` / `.insert(` of `factory_runs`, `factory_gate_answers`, `factory_run_findings` or the approval requests table in a file that does not import `notices`; verify with the rule's own fixture test, failing on a file without the import and passing on one with it.

## 3. The relay

- [ ] 3.1 Add `engine/factory-change-relay.ts`: subscribe at server start, coalesce per factory in a 250 ms window, resolve owner and project from the factories table with a 5-minute cache dropped on the settings write, and send `factory:changed { projectId, runIds | null, kinds }` with `relayToUser`; verify with unit tests on a fake clock: a burst becomes one event, a notice after the flush starts a new window, more than 100 runs send `runIds: null`, and an event carries no run content.
- [ ] 3.2 Add `factory:changed` to the shared browser event union and its payload type; verify with `bun run typecheck`.
- [ ] 3.3 On each flush, run the run-wake phase for that factory (`wakeSubscribedThreadsOf`, with the watcher's context), at most once per factory per 5 s; verify with a test that a run ending for a factory with an idle subscribed thread delivers one wake without a watcher tick, and that a second burst within 5 s does not run the phase again.
- [ ] 3.4 Add metrics `factory.change_events.sent` (`{event}`) and `factory.change_events.runs` (`{run}`) on each flush, and list them in the server's permanent instrumentation; verify they appear in Abbacchio during 5.1.

## 4. The client

- [ ] 4.1 Handle `factory:changed` in `hooks/ws-event-dispatch.ts` through `applyFactoryChanged` in `data/factory/`: invalidate per the design's map (D4), only for the event's project; verify with data-layer tests (`installTestDataLayer`): a `run` event refetches a mounted run list and not another project's, a `gate` event for run R refetches R's mounted gates and leaves unmounted ones unfetched, `runIds: null` invalidates the whole project.
- [ ] 4.2 Raise the fallback intervals of runs, queue runs, active runs, gates, findings and approval requests to 90 s in `data/factory/queries.ts`; verify with a test that each query's `refetchInterval` is 60–120 s, and update the comments that say a reader polls because there is no realtime event.
- [ ] 4.3 Document `factory:changed` in openwiki/architecture/issue-factory.md (writers, relay, event, client map, fallback); verify the page names the notices module and the fallback interval.

## 5. End to end

- [ ] 5.1 On an isolated `dev:instance`, open a factory board, send an issue, and check that the board follows the run (queued → implementing → CI) without waiting for a poll, while `http.client.response_chars` and the call count of `factory.runs*` / `factory.approvalRequests` per hour drop against the same window before the change (Abbacchio); record the before/after numbers in this task.
