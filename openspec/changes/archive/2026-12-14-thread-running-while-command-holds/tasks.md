# Tasks

## 1. Inventory

- [x] 1.1 List every reader of a stored `running` thread status in `packages/runtime/src` and `packages/server/src` (stop route, `isTurnInFlight`, idle reaping, stale marking, storage cleanup, sandbox idle stop, factory waits, automation runs) and note in design.md, under Decision 8, what each does for a held thread; verified by the list being in design.md with a verdict per reader
- [x] 1.2 Confirm the seven `agent:completed` listeners against Decision 3's table and correct the table where the code disagrees; verified by a file:line per row in design.md

## 2. The hold (runtime)

- [x] 2.1 `handleResult`: a `COMPLETE` result with a holding command writes cost only, skips status, `completedAt`, the stage move and the changed-files summary, emits `agent:turn-ended` and `agent:result` with `status: 'running'`, `held: true`; add `held` to `WSResultData`. Tests in `agent-message-handler-auto-continue.test.ts`: held by a command, not held by a service, not held by another thread's command, `waiting` and `failed` unchanged, a failed job lookup completes as before
- [x] 2.2 Bus: add `agent:turn-ended` to `thread-event-bus.ts` and move the listeners per Decision 3 (git status refresh, `AgentEventRouter`, `forgetFinishedStart` on both; the rest on `agent:completed` only); clear `completedEmitted` on a held turn. Test: a held turn followed by a real end emits `agent:completed` exactly once
- [x] 2.3 Update `openwiki/architecture/agent-execution.md` (turn end vs run end) and verify the section names the two events

## 3. Ending a held thread (runtime)

- [x] 3.1 `settleHeldThread(threadId, cause)` in `agent-job-manager.ts`, serialized per thread (design Decision 4: the data channel has no compare-and-set), ending a `running` thread through `AgentEventRouter.completeHeldRun` with the stage move, the changed-files summary, `agent:status` to the browser and `agent:completed` on the bus; metric `thread.held_settled` by cause. Tests: cancel of the only command → `completed` and the queue drains; one of two commands cancelled → still `running`; release to a service → `completed`, the command keeps running; failed wake → `completed`; two concurrent calls write once
- [x] 3.2 Replace `settleJobs` with `settleHeldThread`; `thread:jobs-settled` stays only for a thread that had already ended (Stop), so the queue drains once per settle (design Decision 4); verified by the queue-drain tests and the job manager tests
- [x] 3.3 Stop: the agent's stop already records `stopped` for a `running` thread with no agent process (inventory); the stop path's cancels only drain the queue and never write `completed`. Tests: `agent:stopped` with no process → `stopped` and one `agent:completed`; `cancelThreadJobs` cancels the commands, not the services, and does not end the thread
- [x] 3.4 The turn-end race (Decision 5): `handleResult` calls `settleHeldThread` after a held turn once the agent no longer counts as running. Test: the command is cancelled between the hold decision and the end of the turn → the thread ends `completed`
- [x] 3.5 Wake: test that a held thread reads `running` at every step from the command's end to the agent's start (no ended status written in between), and that the woken turn's end with no command running is a normal `completed` with one `agent:completed`

## 4. Restart and server readers

- [x] 4.1 `markAndListStaleThreads` skips a `running` thread with a running job of kind other than `service`. Repository tests on SQLite: held thread kept, thread with only a service marked `interrupted`, thread with no job marked `interrupted`
- [x] 4.2 Runtime test: after a restart, a held thread whose command's process is gone is woken with the `killed` verdict (extends the existing restart test of `agent-job-manager`)
- [x] 4.3 `factory-thread-waits.ts`: test that a step whose thread is `running` and held is not reported finished, and that `awaitsWake` still covers a `completed` thread with a running job (old runner) and a pending watcher
- [x] 4.4 Apply the fixes task 1.1 found in other server or runtime readers, each with a test; verified by every row of the inventory marked handled

## 5. Client

- [x] 5.1 `result-handler.ts`: a `held` result finalizes the streamed turn and returns before the project refresh, the read mark and the toast, with no "invalid result" warning. Test: a held result leaves the row `running`, flushes the buffered messages and shows no toast
- [x] 5.2 Thread view: with a stored `running` thread and a running command, `MessageStreamStatusTail` shows "Agent is working" above the command card and the composer is in queue mode with Stop enabled. Tests for both, without the masks contributing (status `running`)
- [x] 5.3 Keep `isThreadHeldByJob` / `heldByJob` as the old-runner fallback and say so in their comments; test: a `completed` thread with a running command still shows as working
- [x] 5.4 `client-core` `deriveEffects` and `web-push.ts`: tests that a held result (`status: 'running'`) announces nothing

## 6. Integration

- [x] 6.1 `bun run lint` and `bun run typecheck` pass
- [x] 6.2 Manual run on the local funny: an agent starts `sleep 60` as a command and ends its turn. The sidebar and the thread stay working with no notification; at the command's end the agent runs again and one "Agent finished" notification arrives; repeat with Stop, with cancel from the card and with "Don't wait for this"
  - Run on 2026-12-12 on an isolated instance (`bun run dev:instance`) with Codex `gpt-5.6-terra` and `sleep 40`, through the API and the Socket.IO events the client reads, polling the stored thread and job rows (the browser tool could not start Chromium, so the sidebar was not looked at). Natural end: the turn ended `running` with `held`, no finished result while the command ran, one `completed` result after the woken turn. Stop: `stopped`, command cancelled, no finished result. Cancel: `completed`, no finished result. Don't wait: the command becomes a service and keeps running, the thread `completed`.
  - The first natural run found a bug: a job's end waited for `isAgentRunning`, true while Codex or Claude keep their process warm after the turn, so the thread stayed `running` and the agent was woken only when the idle reaper killed that process (10 min for Codex). The job manager now asks `isTurnOpen` (a live process without its result) in the scan, the check-ins and the wake, as `settleHeldThread` already did.
- [x] 6.3 Factory run on test-funny whose implementer starts a command (watch CI): the step does not move on while the command runs and the run is not announced as finished — Not run: the owner chose not to test on test-funny (2026-12-13). Covered instead by the runtime tests of the hold and by the manual runs of 6.2 (Codex and Antigravity).

## 7. After every runner is updated

- [x] 7.1 Remove `isThreadHeldByJob`, the `heldByJob` argument of `getDisplayThreadStatus` and `ENDED_STATUSES` from the client; verified by `rg` finding no reference and the client tests passing — Done 2026-12-13, once every runner was updated: `rg` finds no reference, the client tests pass.
