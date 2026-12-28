# Tasks

## 1. Before the move

- [x] 1.1 Land `fix-workflow-thread-actions` (tasks 1.1 to 2.1); verify its specs' scenarios pass and that its task 2.2 is marked as moved to 4.1 here
- [x] 1.2 Always show the Workflows button and add the `/workflows` project picker (D11); verify with component tests for zero, one and several picked projects, and that choosing one leaves the filter unchanged
- [x] 1.3 Add the new route to the view registry and the e2e view-switch spec, and update the toolbar text in `CLAUDE.md`; verify the registry tests pass

## 2. Engine and workflow package

- [x] 2.1 Carry run id, journal, gate and signal in the compile context and run called workflows with them (D9); verify with tests that fail today: resume inside a called workflow, the same workflow called from two nodes and from a loop, and cancel inside one
- [x] 2.2 Move `workflowDigest` to `@funny/workflows` and add the bundle type with its limits (D3); verify the digest of the built-in workflows is unchanged and that a bundle over a limit is refused
- [x] 2.3 Add `checkOutput` and the `output_format` diagnostics (D8); verify with table tests (fenced block, plain JSON, prose around it, missing field, wrong type, unsupported feature) and that every built-in workflow still validates
- [x] 2.4 Describe called workflows and `output_format` in `openwiki/architecture/pipelines-and-automation.md`; verify its examples parse with the workflow parser in a test

## 3. Storage

- [x] 3.1 Add the run state machine in `@funny/shared` and list it in `docs/architecture/state-machines.md` (D4); verify with a test of every legal and refused transition
- [x] 3.2 Add the three tables and the partial unique index for SQLite and PostgreSQL (D2); verify the migration runs on both and that a second working run on a thread is refused by the database
- [x] 3.3 Give the journal repository its table as a parameter; verify the factory's journal tests pass unchanged and the same suite passes on the new table
- [x] 3.4 Write the run repository: insert, compare-and-set transitions, lease take / renew / release, list, 90-day cleanup; verify that two concurrent takes give one owner and that a stale owner's write changes nothing

## 4. Runner routes

- [x] 4.1 Add the bundle route for a thread's checkout, setting up the worktree of a thread that has none; verify with route tests: override of a built-in, called workflows, missing worktree, another user's thread
- [x] 4.2 Add `workflow-steps` (start by key, poll, stop) for command, commit, push and pull request (D5); verify that one key starts one process, two keys run in parallel, stop ends the process tree, and an unknown key answers 404

## 5. Driver on the server

- [ ] 5.1 Move `createThreadWaits` to `services/thread-waits/` with its tests and update `MODULES` (D6), as a commit of its own; verify the factory tests and `fitness:factory-modules` pass
- [ ] 5.2 Write the action provider's agent steps with a thread id stored first (D5); verify a crash before creation, after creation and during the turn each leave one thread
- [ ] 5.3 Write its runner steps, waiting for an offline runner; verify: server restart during a command reads its result, runner restart fails it as unknown, and the 24-hour limit
- [ ] 5.4 Enforce structured output with two corrections (D8); verify corrected, never matching, and a restart between corrections
- [ ] 5.5 Write the driver and its lease, sweep and access check (D4), with group keys prefixed per project and owner (D12); verify resume after a restart, take-over by a second process, and removed access
- [ ] 5.6 Write the start use case with its refusals (digest, inputs, thread kind, a run already working, old runner); verify each answers its reason and stores no run
- [ ] 5.7 Write cancel, resume, and cancelling on thread archive and delete; verify cancel against a finishing run leaves one end state and resume keeps finished steps
- [ ] 5.8 Add logs, a span per step and metrics for runs started, ended by outcome and taken over; verify `bun run lint` passes and they arrive in Abbacchio from an isolated instance

## 6. Approvals

- [ ] 6.1 Write the approval store and step, and compile `on_reject` (D7); verify answer after restart, two answers, deadline, cancel while waiting, and `on_reject` receiving the reason
- [ ] 6.2 Show stored approvals in the thread and in the run with the existing approval card, and the dot on the Workflows button; verify with component tests that both sources show and that a second answer says how it was answered

## 7. Browser

- [ ] 7.1 Add the `workflowRuns` contracts, tRPC group and server port (D10), and retire the old REST paths; verify that another user gets 404 on every procedure and that the retired paths do not reach the runner proxy
- [ ] 7.2 Add `data/workflow-runs/` and move the designer, `>> name` and the "differs" toast to it, removing `workflow-run-store.ts`; verify a reload during a run shows every node's state
- [ ] 7.3 Add the run list and run detail to the Workflows view with cancel and resume; verify with component tests and stories for working, waiting, failed and ended runs
- [ ] 7.4 Remove `PipelineDispatcher`, its adapters and the runner's run and cancel routes; verify the post-commit pipeline's tests pass and `fallow audit` reports nothing left unused

## 8. Whole system

- [ ] 8.1 Amend ADR 0002 and update `CLAUDE.md` and the wiki with the two server hosts; verify the paths they name exist
- [ ] 8.2 On an isolated instance, run a workflow with an agent step, an approval, a command and a pull request on a test repository; restart the server and then the runner at each kind of step; verify no step repeats and the run completes after an approval given following both restarts
- [ ] 8.3 Run `bun run lint`, `bun run typecheck` and the test suites of the packages touched; verify they pass
