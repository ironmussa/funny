# Tasks

## 1. Settings, commands and queues (shared, core)

- [x] 1.1 Add `setup` (concurrency, timeoutMs, retries, queues) and object `postCreate` entries to `FunnyProjectConfig` and `funnyProjectConfigSchema`; add `resolveSetupSettings` and `postCreateCommands` in `core/src/ports`; verify with unit tests for defaults, valid values, each out-of-range value (falls back, rest of the file kept) and both entry forms
- [x] 1.2 Add `createCommandQueues()` and the runner-wide instance (`core/src/ports/command-queues.ts`): FIFO per project + queue, limit per acquire, `onPosition`, idempotent release, abort leaves, `snapshot`; verify with unit tests: third waiter waits, other projects and queues do not, positions update, release frees the next, double release is a no-op, an aborted waiter frees nothing and leaves
- [x] 1.3 `setupWorktree` queues each `postCreate` command (D3) with the `queue:<cmd>` step, `isCancelled`, `timeoutMs` and retries; verify with tests that fail on the old code: the third concurrent setup's command starts only after one ends, a command failing once then passing yields no error, a cancelled waiter runs nothing, the timeout comes from the config, named queues are separate

## 2. Other heavy commands (runtime)

- [x] 2.1 Switch every `postCreate` reader to `postCreateCommands` (regression proof, `sandbox-checkout.ts`, `factory-flow-setup-verify.ts`); verify their existing tests pass and add one with an object entry each
- [x] 2.2 Regression proof setup through the queues (D4); verify with a test that a proof's setup command waits while the project's `setup` queue is full
- [ ] 2.3 `funny_run_checks` through the `checks` queue, synchronous and background, with the waiting progress (D4); verify with tests: a third concurrent check waits and its progress says its place, a background run's place is released when its process exits

## 3. Thread creation: required setup, held agent, status (runtime)

- [ ] 3.1 `prepareWorktree` returns `{ worktreePath, setupErrors }`, passes `isCancelled`, keeps the preparation registry for the status route and records the telemetry (D6, D7, D12); update callers and verify existing preparation tests pass
- [ ] 3.2 `requireSetup` on `createThreadSchema` and the create params: failed setup → `worktree:created` `ok: false` naming the command, thread failed, agent not started; verify with tests for required + failed, not required + failed (agent starts), and a thread deleted while waiting (nothing runs)
- [ ] 3.3 `holdAgent`: the thread ends `idle` with its worktree and no message; its first message starts the agent in that worktree without preparing again; verify with tests for both steps
- [ ] 3.4 `GET /api/threads/:id/setup-status` (owner only) from the registry, `unknown` when lost; verify with route tests (queued with position, done, unknown, another user's thread is not found)

## 4. Project settings screen (client)

- [x] 4.1 The runtime config route accepts both `postCreate` forms; `use-project-config.ts` / `ProjectConfigSections.tsx` edit an entry's command text and keep its `queue` (shown as a suffix); verify with tests that editing, adding and removing keep the other entries' queues and the file's `setup`

## 5. Factory: `preparing` (shared, server)

- [ ] 5.1 Add `preparing` with `slot` to `FACTORY_RUN_STATES` (every row gets `slot`), count slots by `slot` in `inFlight` / `hasFreeSlot` / `countActive`; add the reasons `preparing` (with place) and `preparing-ready` to the vocabulary and the run view; migration for `factory_runs.preparation`; update `docs/architecture/state-machines.md`; verify with tests: a preparing run frees its slot, its reason decodes with its place, it offers stop
- [ ] 5.2 `launchNew` goes through `preparing` for a non-own worktree step (D9: CAS to `preparing`, launch with `holdAgent` + `requireSetup`, poll thread and setup status, ready, take a slot, send the prompt), journaled with `preparing` / `prepared-thread` checkpoints; verify with action-provider tests: slot free while setting up, waits for a slot when ready, setup failure fails the step with "Worktree setup failed: …", resume adopts the thread, an old runner (thread goes `running`) is adopted without a second prompt, own read-only and sandbox steps are unchanged
- [ ] 5.3 `dbReadFailure` falls back to the latest failed `worktree:created`; verify with a test for the reason
- [ ] 5.4 Admission (D10): ready preparing runs come off `freeSlots`, admission stops at `2 × max_concurrent` slot-holding + preparing; verify with admission tests for both rules
- [ ] 5.5 Telemetry `factory.run.preparing.duration` and `factory.run.slot_wait.duration`; verify they are recorded in the action-provider tests' telemetry stub

## 6. Factory: stopped / on-hold runs merged outside (server)

- [ ] 6.1 Second pass of the parked sweep (D11) over stopped and on-hold runs with a pull request and a remaining worktree, at most 10 per tick; verify with watcher tests: merged → cleanup with `keepUnsaved`, open or closed → nothing, a run without a remaining worktree is not looked at, its state does not change

## 7. Docs and checks

- [ ] 7.1 Document the queues, `setup` settings, required setup, `holdAgent`, `preparing` and the cleanup in `openwiki/domain/threads-and-worktrees.md`, `openwiki/architecture/issue-factory.md` and CLAUDE.md's factory and worktree notes; verify the documented keys match the schema
- [ ] 7.2 Run lint and typecheck with funny_run_checks and the affected test suites; verify all pass
