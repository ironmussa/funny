# Proposal

## Why

When several worktree threads start at once (the issue factory admitting a batch of runs, or a member opening several threads), every one runs the project's `postCreate` commands (usually `bun install`) at the same time. On a loaded machine they compete for CPU and pass the fixed 120 s per-command timeout: on one project on 2026-12-15, 16 of 139 setups failed (11 %), at a load average of ~25 on 20 cores. A failed setup is not fatal, so the factory's implement agent then works in a worktree without dependencies and cannot run tests or typecheck. Pausing the factory is not the answer: the goal is to run more threads in parallel, so heavy preparation needs its own queue (issue #660).

## What Changes

- A runner runs at most N worktree setups' `postCreate` commands at a time per project. The rest wait in arrival order; the checkout, ports and `.env` copy are not queued. A waiting thread shows its place ("Waiting for setup, 2nd in queue") as a setup step.
- `.funny.json` gets a `setup` block: `concurrency` (default 2), `timeoutMs` (per command, default 120 000, replacing the hard-coded value) and `retries` (a failed command is run again this many times, default 1).
- A thread created with `requireSetup` does not start its agent when its setup still fails after the retries: the thread fails, with the failing command and its error as the reason. The issue factory asks for it on the worktree threads it implements in, so a run fails with "Worktree setup failed: …" instead of letting the agent work without `node_modules`. Every other thread keeps today's best effort.
- A thread deleted while it waits for its turn leaves the queue without running its commands.
- Telemetry: the wait is a span and a histogram (`worktree.setup.queue_wait.duration`).

Not in this change (follow-ups from the issue): a run waiting for setup still counts toward the factory's `max_concurrent`; per-command named queues (`{ "cmd": …, "queue": "install" }`) and queuing the regression proof's and agents' heavy commands; the board's "preparing (2nd in queue)" label; raising `max_concurrent`; removing merged worktrees (the storage cleanup already covers part of it).

## Capabilities

### New Capabilities

- `worktree-setup`: how a runner prepares a new worktree's setup — the per-project setup queue, the `.funny.json` `setup` settings (concurrency, timeout, retries), and required setup for threads that must not start without it (the factory's implement threads).

### Modified Capabilities

## Impact

- `packages/shared`: `.funny.json` schema and type (`setup`), runtime create-thread schema (`requireSetup`).
- `packages/core/src/ports`: a setup queue module; `setupWorktree` takes the queue, the timeout and the retries.
- `packages/runtime`: `worktree-preparation.ts` (queue step, cancellation, required setup), `create-worktree.ts` (fails the thread with a reason), project config route keeps `setup` on save.
- `packages/server`: the factory's launch body asks for `requireSetup` on implementing worktree threads.
- Docs: `openwiki` worktree section and the `.funny.json` reference.
