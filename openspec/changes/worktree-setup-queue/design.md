# Design

## Context

See proposal.md (Why). Today:

- Every new worktree goes through `prepareWorktree` (`runtime/services/thread-service/worktree-preparation.ts`): checkout (`createWorktree`), then `setupWorktree` (`core/src/ports/index.ts`), which syncs Claude assets, allocates ports, copies `.env` files and runs each `.funny.json` `postCreate` command with `executeShell(cmd, { cwd, timeout: 120_000 })`. A failed command is collected in `postCreateErrors` and never fails the preparation.
- A new worktree thread (`create-worktree.ts`) sits in `setting_up` until the preparation ends, then records the `worktree:created` event (with each step and its error), moves to `pending` and starts its agent.
- The factory's implementing steps create such threads through `POST /api/threads` with `branch` + `requireBranch` (`factory-action-provider/threads.ts`, `launchNew`); read-only steps (`own` thread) get `readOnly`. When a thread fails, the factory reads its reason from the last `agent:result` event's `error` (`dbReadFailure`, `factory-thread-waits.ts`); a setup failure today has none, so the run would say only "failed".
- The workflow engine's `ConcurrencyGate` (`createMemoryConcurrencyGate`, `@funny/pipelines`; `createLeaseGate` on the server DB) exists, but reports no queue position, and the lease gate lives on the server while setups run on the runner.

## Goals / Non-Goals

**Goals:** bound concurrent `postCreate` work per project on one runner; configurable timeout and retries; a factory implement thread never starts without a successful setup, and the run says why.

**Non-Goals:** a run waiting for setup leaving the factory's `max_concurrent` (admission counts runs; changing that is an admission design of its own); named per-command queues and queuing the regression proof or agents' own commands; a queue shared across runners or server instances (each runner is one machine: the load it protects is local); the board's queue label; the `.funny.json` settings screen getting fields for `setup` (edited in the file; the screen keeps it).

## Decisions

### D1. An in-process keyed queue on the runner, in `@funny/core/ports`

A small `createSetupQueue()` module (`core/src/ports/setup-queue.ts`) with one runner-wide instance: `acquire(key, limit, { onPosition, signal }) → Promise<release>`. FIFO per key, `limit` read at each acquire (the latest `.funny.json` value wins for grants from then on), `onPosition(n)` called on enqueue and whenever a waiter ahead leaves, `release` idempotent. The key is the project checkout's real path (`realpathSync`), so two spellings of one project share a queue.

_Alternatives:_ reuse `createMemoryConcurrencyGate` — it has groups and priorities but no position callback, and batches/settled outcomes are irrelevant here; adding position reporting to it would widen the workflow engine's port for one caller. The server's `createLeaseGate` — wrong place: the CPU being protected is the runner's, and a server round-trip per setup adds a failure mode (server unreachable → no setup). The queue is keyed by string, so a later "named queue per command" change only changes the key (`<project>:<queue>`).

### D2. Only the `postCreate` phase is queued, inside `setupWorktree`

`setupWorktree` takes options `{ onProgress, queue?, isCancelled? }`. Claude assets, ports and `.env` run first, unqueued (cheap, and ports must be allocated per worktree anyway). If the config has `postCreate` commands, it acquires the queue (reporting step `setup:queue`, label `Waiting for setup (2nd in queue)`, `running` while waiting, `completed` once granted; no step when granted at once), then asks `isCancelled()` and, if true, releases and returns without running commands. Release happens in `finally`, so a throw frees the place. Putting the queue inside `setupWorktree` (not around it in `prepareWorktree`) keeps the cheap steps out and makes every caller of `setupWorktree` queued.

### D3. Settings: `setup` in `.funny.json`, normalized once

`FunnyProjectConfig.setup?: { concurrency?, timeoutMs?, retries? }` in the shared type and zod schema (lenient: the schema accepts any numbers; `resolveSetupSettings(config)` in `core/ports` clamps nothing silently — an out-of-range or non-integer value falls back to its default: concurrency 2, timeoutMs 120 000, retries 1). Ranges: concurrency 1–16, timeoutMs 10 000–1 800 000, retries 0–3. Falling back rather than rejecting the file: a bad `setup` must not drop the rest of the config (`readProjectConfig` returns null on a schema failure). The runtime config route schema and `updateConfig` merge keep `setup` (the passthrough already keeps unknown keys in the file; the route's zod object strips it from the body, which is fine since the screen never sends it).

_Default concurrency 2_ changes behavior for every project with `postCreate` (today unlimited). Two is what the issue proposes and covers a member opening a couple of threads; a project that wants more raises it.

### D4. Retries run inside the held place

A failed command runs again up to `retries` times, keeping the queue place (re-queuing between attempts would only add waiting; the failing cause is usually load or a flaky network, and holding the place is what reduces load). Each attempt reports the same step id `cmd:<cmd>` as `running` again with the label `<cmd> (attempt 2/2)`; the step recorder already restarts a step on a repeated `running`. Only the last attempt's error is kept in `postCreateErrors`.

### D5. Required setup: `requireSetup` on thread creation

Runtime create schema and `ProjectThreadContext.params` get `requireSetup?: boolean`. `prepareWorktree` returns the setup errors along with the path (`{ worktreePath, setupErrors }`) instead of only logging them. In `create-worktree.ts`, when `requireSetup` and `setupErrors` is not empty: record `worktree:created` with `ok: false`, `worktreePath`, the steps and `error: "Worktree setup failed: <first error>"`, and mark the thread failed. The worktree is kept (it is the thread's; cleanup follows the thread as today, and a factory retry reuses or removes it as it already does).

The factory reads that reason: `dbReadFailure` falls back to the latest `worktree:created` event with `ok: false` when the thread has no `agent:result` error. The step then fails with "The agent thread failed: Worktree setup failed: "bun install --frozen-lockfile": timed out after 300 s".

_Alternative:_ emit a synthetic `agent:result` — rejected: the client and the replay store treat it as an agent turn ending, and no agent ran.

Only the `create` flow honors `requireSetup`: the factory creates new worktree threads; idle-start and convert are member actions and keep best effort.

### D6. The factory asks for it on implementing threads

In `launchNew`, the same branch that sets `branch` + `requireBranch` for a non-own step on a worktree scope also sets `requireSetup: true` (`FactoryLaunchBody` gains the field). Read-only own threads do not: they only read. Sandbox scope is not affected (its setup is `sandbox-checkout.ts`, on another machine).

### D7. A thread deleted while waiting

`create-worktree.ts` passes `isCancelled: async () => !(await tm.getThread(threadId))` through `prepareWorktree`. The existing orphan-removal after preparation still removes the worktree.

### D8. Telemetry

`worktree.setup.queue` span (attrs: `queue.position` at enqueue, `queue.limit`, `cancelled`), histogram `worktree.setup.queue_wait.duration` (ms), and `post_create.attempts` on `worktree.prepare`. Logged under namespace `worktree`.

## Risks / Trade-offs

- [Default concurrency 2 slows a member who opens many threads of one project at once] → each waits visibly with its place; raise `setup.concurrency`.
- [The queue is in memory: a runner restart forgets waiters] → those threads are in `setting_up` and already handled by the restart paths (the factory's runner-interruption waits); nothing persisted can be stuck.
- [A slow command holds a place for up to `timeoutMs × (retries + 1)`] → bounded by the settings; the default worst case is 4 min, the issue's example 10 min.
- [Two runners on one machine each run their own queue] → rare (one runner per user per machine); documented.
- [Holding the place during retries delays others] → accepted (D4).

## Migration Plan

No data migration. Ships with a runner deploy (queue, settings, `requireSetup`) and a server deploy (factory launch body, failure reason). Order does not matter: an old runner ignores `requireSetup` (the runtime's `createThreadSchema` is a plain `z.object`, which strips unknown keys), an old server never sends it. Rollback: redeploy the previous builds; `.funny.json` `setup` is ignored by older runners.
