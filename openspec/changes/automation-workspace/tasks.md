# Tasks

## 1. The setting

- [x] 1.1 Migration (UTC-minute name) with `automations.runs_in` and `automation_runs.workspace_cleared_at`, existing runs marked as cleared, both dialects. Verify with the migration tests.
- [x] 1.2 `runs_in` in the file schema and in the create and update inputs, stored and returned, and written by "Save to the repository". Until 4.4 only `worktree` is accepted. Verify with contract and port tests.
- [x] 1.3 Approval covers `runs_in` in both directions, and old approvals stay valid. Verify with a test that uses an approval stored before this change.

## 2. A run in a worktree

- [x] 2.1 Runner: a held thread created with an explicit title keeps it at its first message. Verify with a messaging test.
- [x] 2.2 Runner: the check job runs in a thread's workspace and reports its commit; the trial keeps the temporary worktree. Verify with a test on a real repository.
- [x] 2.3 Server: a run without a check starts in a worktree of the remote's default branch. Verify with scheduler tests.
- [x] 2.4 Server: a checked run creates its thread held, waits for the workspace, runs the check there and sends the first message with the findings. The prompt no longer mentions `git show`. Verify each branch of the diagram in design D2 with a test.

## 3. Cleanup

- [x] 3.1 A run whose agent never started is ended, unlinked, and then its thread and workspace are deleted. Verify that the run is still in the history.
- [x] 3.2 A run whose agent started loses its workspace when it ends, not before the second request for its answer. Verify both.
- [x] 3.3 The hourly sweep retries what was not removed, and covers a check lost with its server. Verify with the runner offline, then back.
- [x] 3.4 A message in the thread of an ended run shows the removed-worktree notice and does not use the main checkout. Verify with a runtime test.
- [x] 3.5 Guide, state-machines page and openwiki for groups 1-3. Verify that the guide's example file passes the schema.
- [x] 3.6 On a `dev:instance`, run one automation with something new and one with nothing new. Verify that no worktree or branch is left, and that the main checkout did not change.

## 4. A run in a sandbox

- [x] 4.1 The sandbox launcher holds an agent, and an automation's sandbox takes the last rank. Verify with launcher and queue tests, a failed machine included.
- [x] 4.2 The check reaches the sandbox's runner, wakes it if it sleeps, and keeps it awake. Verify with a request test.
- [x] 4.3 The end of a run destroys the machine, and a later message can open a new one. Verify with a lifecycle test.
- [x] 4.4 Accept `sandbox`, and refuse it with the reason when the provider or the sandbox settings do not allow it, on save, turn on, approval and run. Verify each.
- [x] 4.5 Client: "Runs in" in the form, with the cost and where a trial runs; old and new place in the approval; a settings-index entry if it is a setting row; three locales. Verify with component tests and a story.
- [x] 4.6 Guide: `runs_in`, what a sandbox isolates, and which checks need the member's machine. Verify that its example passes the schema.
- [ ] 4.7 Run one automation in a real sandbox, with and without findings. Verify that no machine is left.

## 5. Integration

- [x] 5.1 `bun run lint`, `bun run typecheck` and the affected suites pass, with the migration also run on PostgreSQL.
