# Proposal

## Why

When several worktree threads start at once (the issue factory admitting a batch of runs, or a member opening several threads), every one runs the project's `postCreate` commands (usually `bun install`) at the same time. On a loaded machine they compete for CPU and pass the fixed 120 s per-command timeout: on one project on 2026-12-15, 16 of 139 setups failed (11 %), at a load average of ~25 on 20 cores. A failed setup is not fatal, so the factory's implement agent then works in a worktree without dependencies and cannot run tests or typecheck. Meanwhile a run holds one of the factory's `max_concurrent` agent slots for its whole setup, so the slots that should run agents wait on installs, and finished runs' worktrees pile up on disk (12 GB across 14 worktrees). Pausing the factory is not the answer: the goal is to run more threads in parallel, so heavy work needs its own queues (issue #660).

## What Changes

- **Named heavy-command queues on the runner, per project.** Each queue runs at most N commands at a time and the rest wait in arrival order. `postCreate` commands use the `setup` queue unless an entry names another (`{ "cmd": "…", "queue": "install" }`). The regression proof's setup commands use the same queues, and `funny_run_checks` (agents' tests, typechecks, lint, builds) uses the `checks` queue. A waiting thread shows its place ("Waiting for setup, 2nd in queue").
- **`.funny.json` `setup` block:** `concurrency` (the `setup` queue, default 2), `timeoutMs` (per command, default 120 000, replacing the hard-coded value), `retries` (default 1) and `queues` (limits of named queues, e.g. `{ "install": 2, "checks": 3 }`).
- **Required setup.** A thread created with `requireSetup` never starts its agent after a failed setup: it fails, naming the command and its error. The factory's implementing threads ask for it, so a run fails with "Worktree setup failed: …" instead of letting its agent work without `node_modules`.
- **A factory run prepares its worktree without an agent slot.** New run state `preparing`: before its implement agent, the run releases its slot, has the runner create the thread and prepare its worktree with the agent held back, and takes a slot again only when its worktree is ready; then the agent starts. Ready runs take free slots before new admissions; at most `max_concurrent` runs prepare at once. The board shows "Preparing the worktree (2nd in queue)" or "Worktree ready, waiting for a free slot". `max_concurrent` stays a hard limit on running agents, so it can be raised safely (no code change: it already allows up to 20).
- **Worktrees of runs merged outside the factory.** A stopped or on-hold run whose pull request was later merged by someone has its worktrees removed when nothing would be lost (no uncommitted changes, no unpushed commits). Failed and waiting runs are already closed and cleaned that way.
- A thread deleted while it waits for a queue place leaves the queue without running its commands. Telemetry for the waits.

**BREAKING (behavior):** projects with `postCreate` commands now run at most 2 setups at a time by default (today unlimited).

## Capabilities

### New Capabilities

- `worktree-setup`: how a runner prepares a new worktree and runs heavy commands — named per-project queues (setup, checks, regression proof), the `.funny.json` `setup` settings, required setup, and threads created with their agent held until they are started.

### Modified Capabilities

- `issue-factory`: a run prepares its worktree in a slot-free `preparing` state before its implement agent, admission and slots account for it, the board words it, and stopped or on-hold runs merged outside the factory have their worktrees removed.

## Impact

- `packages/shared`: `.funny.json` schema and type (`setup`, object `postCreate` entries), runtime create-thread schema (`requireSetup`, `holdAgent`), factory run state table and reason vocabulary (`preparing`), a `factory_runs` column (migration).
- `packages/core/src/ports`: the queue module, `postCreateCommands()`; `setupWorktree` takes the queue, the timeout and the retries.
- `packages/runtime`: worktree preparation, thread creation (required setup, held agent, setup-status route), regression proof, `funny_run_checks`, sandbox checkout and flow setup verification read the normalized commands.
- `packages/server`: factory action provider (implement launch through `preparing`), run writes and slot counting, admission, watcher cleanup sweep.
- `packages/client`: the project settings screen keeps object `postCreate` entries; the board words the new reasons (through the vocabulary).
- Docs: `openwiki` worktree and factory pages, CLAUDE.md.
