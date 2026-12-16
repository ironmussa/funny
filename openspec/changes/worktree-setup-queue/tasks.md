# Tasks

## 1. Setup settings and queue (core, shared)

- [ ] 1.1 Add `setup?: { concurrency?, timeoutMs?, retries? }` to `FunnyProjectConfig` and `funnyProjectConfigSchema` (lenient numbers), and `resolveSetupSettings(config)` in `core/src/ports` with defaults 2 / 120 000 / 1 and range fallback; verify with unit tests for defaults, valid values and each out-of-range value
- [ ] 1.2 Add `createSetupQueue()` and the runner-wide instance in `core/src/ports/setup-queue.ts` (FIFO per key, limit per acquire, `onPosition`, idempotent release, abort leaves the queue); verify with unit tests: third waiter waits, other keys do not, positions update, release frees the next, double release is a no-op
- [ ] 1.3 Run `postCreate` in `setupWorktree` through the queue keyed by the project's real path, with `setup:queue` step, `isCancelled`, `timeoutMs` and retries (D2, D4); verify with tests that fail on the old code: commands of a third concurrent setup start only after one ends, a command failing once then passing yields no error, a cancelled waiter runs nothing, the timeout comes from the config

## 2. Required setup (runtime)

- [ ] 2.1 `prepareWorktree` returns `{ worktreePath, setupErrors }`, passes `isCancelled`, and records the queue span / wait histogram / attempts (D7, D8); update its callers and verify the existing worktree-preparation tests pass
- [ ] 2.2 Add `requireSetup` to `createThreadSchema` and the thread create params; in `create-worktree.ts` fail the thread with a `worktree:created` `ok: false` event naming the command when `requireSetup` and the setup failed, and pass `isCancelled` from the thread row; verify with tests: required + failed setup → thread failed, agent not started, event error names the command; not required → agent starts
- [ ] 2.3 Keep `setup` when the project config is saved (`updateConfig` merge already passes through; add a test that saving `postCreate` keeps an existing `setup`)

## 3. Factory (server)

- [ ] 3.1 Send `requireSetup: true` with `branch` + `requireBranch` in `launchNew` for non-own worktree steps (`FactoryLaunchBody`); verify with a test that the implement launch body has it and a read-only own step's does not
- [ ] 3.2 `dbReadFailure` falls back to the latest `worktree:created` event with `ok: false`; verify with a test that a thread failed by its setup gives the reason "Worktree setup failed: …"

## 4. Docs and checks

- [ ] 4.1 Document `setup` (concurrency, timeoutMs, retries, the queue and required setup) in `openwiki/domain/threads-and-worktrees.md` and CLAUDE.md's worktree notes; verify the documented keys match the schema
- [ ] 4.2 Run lint and typecheck with funny_run_checks and the affected test suites; verify all pass
