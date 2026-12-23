# Tasks

## 1. Storage and limits

- [ ] 1.1 Add `thread_crews` (limits, states seen, cursor, wakes left) to the SQLite and PostgreSQL schemas and `migrate.ts`. Verify the migration tests on both.
- [ ] 1.2 Add the crew repository as the table's one writer, with compare-and-set claims. Verify two concurrent claims let one win.
- [ ] 1.3 Add the pure limit decision (pools, statuses, starts per hour, budget) and an atomic reservation. Verify the sixth child, parallel calls and a reached budget.

## 2. Spawning

- [ ] 2.1 Send every spawn of an orchestrator through `data:spawn_thread`, and refuse one on the runner path. Verify with a runtime test per mode.
- [ ] 2.2 Default to `sandbox` from the parent's stored policy, with no fallback. Verify a missing connection starts no thread, and a Default thread is unchanged.
- [ ] 2.3 Apply the limits to spawns and to `funny_send_to_thread` toward an idle child. Verify each refusal names the limit.

## 3. Crew wake

- [ ] 3.1 Extract the claim and put-back shared with `factory_run_wakes`. Verify the factory's wake tests still pass.
- [ ] 3.2 Derive events from stored thread and sandbox states. Verify each event, and a child that ends twice.
- [ ] 3.3 Deliver on a status write and on a periodic pass: grouped, idle only, urgent without delay. Verify restart, offline runner and two processes.
- [ ] 3.4 Bound consecutive wakes and stop at the budget. Verify the last notice comes once and an owner's message restores the wakes.
- [ ] 3.5 Write the wake from a template. Verify a child's title and text never appear in it.

## 4. Reading a sandbox child

- [ ] 4.1 Add `data:thread_changes` through `withRunnerFor` to the child's sandbox runner, waking it if stopped. Verify another owner's thread is refused before any request.
- [ ] 4.2 Use it in `funny_thread_changes`, and mark a sandbox child's messages and changes as data. Verify with tool tests.

## 5. Coordination

- [ ] 5.1 Accept `base` and `baseThread` in the spawn, create the child's branch in the sandbox checkout, and fail on a missing base for a crew child. Verify against a local bare remote: two children, a stacked child, a missing base.
- [ ] 5.2 Add `crew_reports`, `data:crew_report` (allowed from the child's own sandbox) and `funny_crew_report`. Verify done without a push is refused, and another thread's report too.
- [ ] 5.3 Add report outcomes and "ended without a report" to the wake. Verify the summary and question never appear in it.
- [ ] 5.4 Add `data:crew_status` and `funny_crew_status` through the GitHub gateway. Verify a moved branch, markers and that only the crew is listed.
- [ ] 5.5 Add `paths` and `allowOverlap` with the factory's path matching. Verify overlap, a stacked child and a merged sibling.

## 6. Instructions and interface

- [ ] 6.1 Update the `[ORCHESTRATOR]` block and the tool descriptions: sandbox by default, the loop of D8, when to use the factory, reviewers without the author's summary. Add a `[CREW]` block for the children. Verify the prompt tests.
- [ ] 6.2 Add the owner-only procedure and the limits control in an orchestrator thread, showing places used and reported cost. Verify with a component test and that a sharee is refused.

## 7. Close

- [ ] 7.1 Add the new tools to the Orchestrator allowlist and update `CLAUDE.md` and `openwiki/architecture/agent-execution.md`.
- [ ] 7.2 Run `bun run lint`, `bun run typecheck` and the affected tests.
- [ ] 7.3 Run two dependent pieces and a reviewer: the second starts from the first's reported commit and nothing is merged.
- [ ] 7.4 On an isolated instance, run an orchestrator with six tasks: five sandboxes work, the sixth waits for a place, each end wakes it once, and no agent process but the orchestrator's runs on the laptop.
