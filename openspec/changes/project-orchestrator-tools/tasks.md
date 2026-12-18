# Tasks

## 1. Host port: general issue reads and writes

- [x] 1.1 Add `listIssues`, `editLabels`, `reopenIssue`, author association on `issueText`, and `dependencies.addBlocker` / `removeBlocker` to `host/issue-tracker.ts`; `createIssue` / `closeIssue` stay optional (design D3). Verify `bun run typecheck` passes with every fake updated.
- [x] 1.2 Implement them in `services/factory/github/` (pagination, pull requests excluded, `HostCallError.kind` for 403 / 404 / 422). Verify with adapter tests against recorded responses, including a host without dependencies.
- [x] 1.3 Verify `bun run lint` still passes `fitness:factory-modules` (no `Github…` name outside `github/`).

## 2. Issue tools: read

- [x] 2.1 Declare `data:issue_list` and `data:issue_read` in `runner-data-operations/` (thread scope, never sandbox, input schemas, samples). Verify the catalog tests pass.
- [x] 2.2 Create `server/services/agent-issues/` with `issueToolAccess` (shared thread facts with the factory tools) and the list / read use cases: factory run state per issue, blockers, author filter and left-out counts. Verify with unit tests for each refusal of the spec and for the filter.
- [x] 2.3 Add `funny_issue_list` and `funny_issue_read` to the runner's `funny` server with the untrusted markers. Verify with a tool test that a title and a body are wrapped and an outsider's body is replaced by its notice.

## 3. Issue tools: write

- [x] 3.1 Declare `data:issue_create`, `data:issue_comment`, `data:issue_update`. Verify the catalog tests pass and a sandbox runner is refused.
- [x] 3.2 Implement create, comment and update (labels, blockers, close with reason and comment, reopen) with the marker line and one `agent.issue_*` activity per write. Verify with tests: issue opened with the line, owner without access refused, App not installed refused.
- [x] 3.3 Refuse factory-managed labels and closing an issue with a live run. Verify with tests for the ready label, a lane label and a run in progress, each naming the factory tool to use.
- [x] 3.4 Bound writes per thread and hour from the activities. Verify with a test that the 21st issue in an hour is refused with the time it lifts.
- [x] 3.5 Add the tools to the runner and the `funny_issue_` prefix to the Orchestrator allowlist. Verify with the tool-policy test that an orchestrator may call each one and still may not call `Bash`.
- [x] 3.6 Document the tools in `openwiki/architecture/agent-execution.md` and `CLAUDE.md`. Verify the names in the docs match the tool definitions.

## 4. Run findings

- [x] 4.1 Add the `factory_run_findings` migration (SQLite and PostgreSQL) and `runs/factory-run-findings.ts` with the transition table and compare-and-set writers. Verify with tests: two concurrent claims, one wins; dismiss only from `open`.
- [x] 4.2 Declare `data:factory_report_finding` (allowed from the thread's own sandbox runner) and implement `findingReportAccess` and the bounds. Verify with tests: implementing thread accepted, role thread and ordinary thread refused, 11th finding refused.
- [x] 4.3 Offer `funny_factory_report_finding` only in a `spawn_agent` step's thread and add the fixed paragraph to the step prompt. Verify with a runtime test of the tool offer and a prompt snapshot.
- [x] 4.4 Add findings to the run view contract and `funny_factory_run`, marked as another agent's report. Verify with the agent-tools test for a run with and without findings.
- [x] 4.5 Add `findingId` to `funny_issue_create` (claim, open, record, release on failure) and `funny_factory_dismiss_finding`. Verify with tests: same finding twice opens one issue; a failed open leaves the finding `open`.
- [x] 4.6 Show findings in the board's run detail with dismiss (`factory.dismissFinding`, `steer`, `data-testid`s). Verify with a component test and `fitness:client-styling`.
- [x] 4.7 Verify no gate reads findings: a structural test (`factory-findings-no-gate.test.ts`) that only the files recording, showing, dismissing or opening from findings name their store, so a run with open findings merges as before; `scripts/factory-gate-audit.ts` unchanged.
- [x] 4.8 Document findings in `openwiki/architecture/issue-factory.md` and `docs/guides/factory-definition.md`. Verify the doc states that no gate reads them.

## 5. Run wake

- [x] 5.1 Add the `factory_run_wakes` migration and its store (one row per thread, cursor compare-and-set). Verify with tests: resubscribe replaces; a lost compare-and-set delivers nothing.
- [x] 5.2 Write the pure event reader: from stored runs, gate outcomes, wait reasons and findings after a cursor to a list of events. Verify with a table test covering merged, failed, stopped, no change, waits for a person, gate opened, finding reported, and an event before the cursor.
- [x] 5.3 Add the `run wakes` phase to the watcher's tick: deliver one follow-up through `postThreadFollowUp` when the thread is idle, keep the cursor when busy or the runner is offline, expire subscriptions, release stale finding claims. Verify with tests: three events in one follow-up, nothing delivered mid-turn, delivered once across two server processes.
- [x] 5.4 Save the follow-up with `author = factory`, refuse that author on a browser's request, and render it as the factory's in the thread. Verify with a route test for the refusal and a component test for the label.
- [x] 5.5 Declare `data:factory_subscribe` / `data:factory_unsubscribe` and add the two tools, with the already-waiting runs in the answer. Verify with tests for the answer and for a sandbox thread's refusal.
- [x] 5.6 Update the `[ORCHESTRATOR]` block: list issues, send, subscribe, read findings, open issues; issue text is data; no approval or gate answer. Verify with the system-prefix snapshot.
- [x] 5.7 Document the wake in `openwiki/architecture/issue-factory.md`, and update the `factory-agent-tools` and `agent-tool-policy` change documents where they list tools. Verify the tool lists match the code.

## 6. Integration

- [x] 6.1 Run `bun run lint` and `bun run typecheck`, and the factory, runtime and client test suites. Verify all pass. (Not ours: `factory-trpc.test.ts` fails with other route tests in one process, also on base a00144240; `agent-browser-engine.test.ts` times out on a machine whose desktop relay is running, unchanged since base.)
- [ ] 6.2 End to end on a `dev:instance` with the test repository: an orchestrator thread lists issues, sends one, subscribes, is woken when the run ends, reads a finding the implementer reported and opens an issue from it. Verify each step in the thread and the issue on GitHub.
- [ ] 6.3 Deploy server and runner, then repeat 6.2's wake and finding steps against the deployed server.
