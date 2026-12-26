# Design

## Context

See proposal.md (Why). Today:

- Every new worktree goes through `prepareWorktree` (`runtime/services/thread-service/worktree-preparation.ts`): checkout (`createWorktree`), then `setupWorktree` (`core/src/ports/index.ts`), which syncs Claude assets, allocates ports, copies `.env` files and runs each `.funny.json` `postCreate` command with `executeShell(cmd, { cwd, timeout: 120_000 })`. A failed command is collected in `postCreateErrors` and never fails the preparation.
- A new worktree thread (`create-worktree.ts`) sits in `setting_up` until the preparation ends, records the `worktree:created` event (each step and its error), moves to `pending` and starts its agent. The thread machine already allows `setting_up → idle` (an idle thread whose worktree was prepared, no agent), and a message to an idle thread starts its agent (`update.ts`).
- Other heavy commands on the runner: the regression proof runs the flow's `setup_command` or the head's `postCreate` in temporary worktrees (`regression-proof.ts`); `funny_run_checks` runs tests / typecheck / lint / build in the runner (synchronous) or in a `run-cli` process (background, `services/checks/`).
- Factory: a run takes a `max_concurrent` slot at admission (`startInFlight` → `queued`, under `withFreeSlot`) and holds it while its state's phase is `in-flight` (`FACTORY_RUN_STATES`, `inFlight()` counts by phase). Implementing steps create the thread through `POST /api/threads` with `branch` + `requireBranch` (`factory-action-provider/threads.ts`, `launchNew`, journaled with `launching` / `thread` checkpoints); a failed thread's reason is read from its last `agent:result` error (`dbReadFailure`). Failed and waiting runs whose pull request was merged outside the factory are closed as merged and their worktrees removed (`factory-watcher-parked.ts`); stopped and on-hold runs are not looked at again.
- The workflow engine's `ConcurrencyGate` (`createMemoryConcurrencyGate`, `createLeaseGate`) exists, but reports no queue position, and the lease gate lives on the server while the load is the runner's.

## Goals / Non-Goals

**Goals:** bound concurrent heavy work per project on one runner, with named queues; configurable timeout and retries; a factory implement agent never starts without a successful setup; a run's setup holds no agent slot while `max_concurrent` stays a hard limit on running agents; remove the worktrees of stopped / on-hold runs merged outside the factory.

**Non-Goals:** a queue shared across runners or server instances (each runner is one machine: the load it protects is local); queuing commands an agent runs through its own Bash (only `funny_run_checks`; the agent is told to prefer it, as today); changing `max_concurrent`'s default or range (it already allows 20; raising it is a member's setting); preparing worktrees for runs still in the factory's queue (before triage); a settings-screen editor for `setup` (edited in the file; the screen keeps it).

## Decisions

### D1. An in-process keyed queue on the runner, in `@funny/core/ports`

`createCommandQueues()` (`core/src/ports/command-queues.ts`) with one runner-wide instance: `acquire({ project, queue, limit, signal, onPosition }) → Promise<release>`. FIFO per `(project real path, queue name)`, `limit` read at each acquire (the latest `.funny.json` wins for grants from then on), `onPosition(n)` on enqueue and whenever a waiter ahead leaves, `release` idempotent, an aborted waiter leaves. `snapshot(project)` lists waiters and holders per queue, for the setup-status route (D6) and logs.

_Alternatives:_ `createMemoryConcurrencyGate` has groups and priorities but no position callback, and its batches are irrelevant here; widening the workflow engine's port for one caller was rejected. The server's `createLeaseGate`: wrong place (the CPU is the runner's) and a server round-trip per command adds a failure mode.

### D2. Settings and commands, normalized once

`FunnyProjectConfig.setup?: { concurrency?, timeoutMs?, retries?, queues?: Record<string, number> }` and `postCreate?: (string | { cmd: string; queue?: string })[]` in the shared type and zod schema (lenient numbers). Two pure helpers in `core/ports`: `resolveSetupSettings(config)` (defaults and range fallback: an out-of-range value falls back, the file is never discarded for it, because `readProjectConfig` returns null on a schema failure) and `postCreateCommands(config) → { cmd, queue }[]`. Every reader of `postCreate` uses the helper: `setupWorktree`, the regression proof, `sandbox-checkout.ts`, `factory-flow-setup-verify.ts`. Queue limit: `setup` → `concurrency`; else `queues[name]`, `checks` default 2, any other 1.

The settings screen (`use-project-config.ts`) edits each entry's command text and writes back the entry with its `queue`; the runtime config route accepts both forms, and `updateConfig` keeps `setup` (unknown keys already pass through).

### D3. `setupWorktree` queues each command; retries keep the place

Claude assets, ports and `.env` run first, unqueued. Then for each command: acquire its queue (step `queue:<cmd>`, label `Waiting for setup (2nd in queue)`, `running` while it waits, `completed` once granted; no step when granted at once), ask `isCancelled()` (D7) and stop if true, run with `timeoutMs`, retry up to `retries` times while holding the place (label `<cmd> (attempt 2/2)`; the step recorder restarts a step on a repeated `running`), release in `finally`. Per command rather than per setup, so named queues mean what they say and a setup's cheap commands do not wait behind its heavy one. Only the last attempt's error is kept.

### D4. Regression proof and `funny_run_checks` use the queues

`ProofRun.setup` acquires each command's queue around `runShellCommand` (the flow's `setup_command` uses `setup`); its wait counts against the proof's own time budget, as the command would. `funny_run_checks`: the runner acquires the `checks` queue before it runs a synchronous check or spawns a background `run-cli`, and releases when the run ends (synchronous) or its process exits (background, the existing owner file / exit handling); a synchronous run's summary says how long it waited; a background run answers at once with its place and its job is spawned when the place is granted (the progress file's format is unchanged).

### D5. Required setup and held agent on thread creation

Runtime `createThreadSchema` gets `requireSetup?: boolean` and `holdAgent?: boolean` (worktree mode only; `holdAgent` implies `requireSetup`). `prepareWorktree` returns `{ worktreePath, setupErrors }` instead of only logging the errors.

- `requireSetup` and `setupErrors` not empty: record `worktree:created` with `ok: false`, `worktreePath`, the steps and `error: "Worktree setup failed: <command>: <error>"`, and mark the thread failed. The worktree is kept (cleanup follows the thread, and a factory retry reuses or removes it as today).
- `holdAgent`: the body's prompt is neither stored nor sent (the server sends it later as the first message; an old runner that ignores `holdAgent` starts with it, see Risks); after a successful setup the thread moves `setting_up → idle` (stage `in_progress`) with its worktree, and `worktree:created` is recorded `ok: true`. Its first message starts the agent through the existing idle-thread path, which skips preparation since `worktreePath` is set.

The factory reads a setup failure through `dbReadFailure`, falling back to the latest `worktree:created` with `ok: false` when the thread has no `agent:result` error. _Alternative:_ a synthetic `agent:result` — rejected: the client and the replay store treat it as an agent turn ending, and no agent ran.

### D6. Setup status route on the runner

`GET /api/threads/:id/setup-status` (owner only, through the certified sink from the server) answers `{ phase: 'creating' | 'queued' | 'running' | 'done' | 'failed' | 'unknown', queue?, position? }` from the in-memory preparation registry (filled by `prepareWorktree` from its progress and the queue's `onPosition`). `unknown` after a runner restart, when the thread is still `setting_up`: the preparation is lost.

### D7. A thread deleted while waiting

`create-worktree.ts` passes `isCancelled: async () => !(await tm.getThread(threadId))` through `prepareWorktree`; the existing orphan removal after preparation still removes the worktree.

### D8. Run state `preparing`, slot-free, in the vocabulary

`FACTORY_RUN_STATES.preparing = { phase: 'in-flight', settled: false, slot: false }`; every other row gets `slot` (true for in-flight states). Slot counting (`inFlight` / `hasFreeSlot` / `countActive`) counts states with `slot: true` instead of excluding phases, so one table decides it. Keeping the `in-flight` phase means a flow still drives the run: the board's phase columns, stop, and `offeredFactoryRunControls` treat it as in flight without new phase handling. No new column: a preparing run keeps where it stands in its stored reason (`failure_reason`, which already says why a run waits and is compared in SQL): the fixed reasons `preparing` and `preparing-ready` and the encoded `preparing-queued` (queue and place). Ready runs are counted by that text (`countPreparing`). `decodeFactoryRunReason` reads them, and the run view carries them like any other reason. State machine doc (`docs/architecture/state-machines.md`) gets the new transitions.

### D9. The implement launch through `preparing`

In `launchNew`, for a non-own step on a `worktree` scope (the run's first thread on its branch; a follow-up step never creates one), before `threads.launch`:

1. Compare-and-set the run from its in-flight state to `preparing` (frees the slot), checkpoint later (step 2).
2. Launch the thread with the step's body (its prompt included) plus `holdAgent: true` and `requireSetup: true`; a runner that knows `holdAgent` neither stores nor sends that prompt. Checkpoint `{ phase: 'preparing', threadId }`.
3. Poll every 5 s: the thread row (`setting_up` / `idle` / `failed`) and, while `setting_up`, the runner's setup status (D6) to write `preparation.position`. `failed` → the step fails with the thread's failure (D5). `idle` → `preparation.phase = 'ready'`, `readyAt`. `unknown` for 2 polls, or the runner offline past the existing runner-interruption grace → the step fails ("the runner restarted while preparing the worktree"), and a retry starts over.
4. Ready: take a slot with `withFreeSlot` + compare-and-set `preparing → working`; when there is none, wait and try again (every 5 s, woken on slot release in this process).
5. Send the step's prompt as the thread's first message (`sendFactoryFollowUp`, with the step's agent options) and continue as a launched step (`thread` checkpoint, `after` = the follow-up).

Resume after a server restart adopts the `preparing` checkpoint (or a held thread found by an interrupted `launching` one) (no second thread). Stop on a preparing run stops the thread and frees nothing (it holds no slot). The step's existing staleness clock starts at step 5, so a long queue never times the agent out.

_Alternatives:_ (a) release the slot while the normal thread is `setting_up` and let its agent start at once: `max_concurrent` becomes soft. (b) A separate runner "prepare worktree" job, then a thread adopting the worktree: needs worktree adoption and a second checkout record; `holdAgent` reuses the idle-thread path instead.

The host turns preparing on (`prepareWorktrees` on the watcher, set by the server's Bun host): the capability `threads.preparation` is null without a `setupStatus` port, so tests and hosts without it launch as before. The pause between looks is the capability's `pause` (5 s), so tests run it at once.

### D10. Admission order and the preparing budget

`freeSlots` = `max_concurrent − slot-holding runs − ready preparing runs`, so a freed slot goes to a ready run first (its step takes it on its next poll; a ready run is never starved by admissions). Admission also stops while `slot-holding + preparing ≥ 2 × max_concurrent`, which bounds worktrees being prepared at `max_concurrent`. No deadlock: entering `preparing` never waits (it only gives a slot up), and slot-holding runs move on without waiting for preparing ones.

### D11. Stopped / on-hold runs merged outside the factory

The watcher's parked sweep gets a second pass over `stopped` and `on_hold` runs that have a pull request and a thread with a `worktree_path` (one DB query; worktrees removed drop out of it, so each merge is looked at once after it happens). For each (at most 10 per tick per factory): read the PR state; when `merged`, `cleanupFactoryWorktrees(..., { keepUnsaved: true, reason: 'merged' })` (the runner removes only what loses nothing and reports the kept ones). The run's state is not changed: a stopped run stays stopped. Runs closed by the existing path keep that path.

### D12. Telemetry

Runner: span `command.queue.wait` (attrs `queue`, `position`, `limit`, `cancelled`, `source`: setup / proof / checks), histogram `command.queue.wait.duration` (ms), `post_create.attempts` on `worktree.prepare`. Server: `factory.run.preparing.duration` and `factory.run.slot_wait.duration` histograms; logs under namespaces `worktree` and `factory`.

## Risks / Trade-offs

- [Default `setup` limit 2 slows a member who opens many threads of one project at once] → each waits visibly with its place; raise `setup.concurrency`.
- [The queues are in memory: a runner restart forgets waiters] → threads in `setting_up` are already handled by restart paths; a preparing run fails with a clear reason and can be retried (D9.3).
- [Two server instances poll the same preparing run] → only the instance running the run's flow drives it (existing flow ownership); every write is a compare-and-set on `state = 'preparing'`.
- [A ready run waits for a slot while its worktree sits idle] → bounded by the preparing budget (D10); stopping it frees the worktree through the existing cleanup.
- [Holding the place during retries delays others] → accepted (D3); bounded by `timeoutMs × (retries + 1)`.
- [`checks` queue delays an agent's tests] → that is the point under load; default 2 per project, configurable; the progress card says why it waits.
- [Old runner without `holdAgent`] → it strips the unknown key and starts the agent at once with the prompt the body still carries (D9.2), as today. The step sees the thread leave `setting_up` as `pending` / `running` instead of `idle`, moves the run to `working` without waiting for a slot (a brief overshoot only during a rollout), and adopts the thread as launched without sending the prompt again.

## Migration Plan

No migration. Deploy the runner first, then the server; the order is safe either way (an old runner ignores `holdAgent`, see Risks; an old server never sends it). Rollback: redeploy the previous builds; a run left `preparing` by a rolled-back server is a state the old server does not know — the migration's down path is not needed, but before rollback stop or let preparing runs finish (documented in the runbook).
