# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- `AgentMessageHandler.handleResult` (`runtime/services/agent-message-handler.ts`) turns a result into a thread transition (`COMPLETE` / `FAIL` / `WAIT`), writes status and `completedAt`, moves the stage to `review`, emits the bus event `agent:completed` and the browser event `agent:result`, and persists the changed-files summary.
- `agent:completed` has seven listeners: queue drain, git status refresh, git watcher stop, the comment handler, pipeline agent steps (`git-pipelines/agent-completion.ts`), `AgentEventRouter` and `agent-lifecycle`'s `forgetFinishedStart`. Some are about the _process_ having ended its turn, some about the _run_ being over.
- `agent-job-manager.ts` already keeps a job `running` while its agent's turn is open (`completionWaitsForTurn`), so a job never ends "under" a turn: the scan after the turn records the end and wakes the agent (`onTerminal` → `wakeAgent`). A job that ends with no turn to follow (cancel, release, failed wake) calls `settleJobs`, which only drains the queue.
- "Is the agent running" has two meanings today: the in-memory process (`isAgentRunning`) and the stored status. Code that decides whether a turn can be cut (`isTurnInFlight`) uses both.
- The server marks `running` threads of a reconnecting runner as `interrupted` (`markAndListStaleThreads`).
- Automations run in read-only threads, which have no MCP tools and so cannot start a command: they are not affected.

The repository rule (docs/architecture/state-machines.md): a status transition is computed from the stored state and written with a compare-and-set; no long-lived second copy.

## Goals / Non-Goals

**Goals:**

- The stored status alone says whether a thread's run is over. A reader that knows nothing about jobs is right by default.
- One writer ends a held thread, from stored state.
- Either side (runner, server + client) can be deployed first.

**Non-Goals:**

- A queued follow-up. The turn before it still ends as `completed` with `continuesAutomatically`, and the queue starts the agent within seconds. Holding there would leave a thread `running` forever when the drain fails.
- A pending watcher (`funny_watch`). It can be an hour away; the thread is the user's meanwhile. The factory keeps `awaitsWake` for it.
- A new thread status (`holding`). See Decision 1.
- Changing how a follow-up queues behind a command or how the thread view draws the wait (`job-check-ins`).

## Decisions

### 1. No new status: a held thread is `running`

A held turn applies no transition. The thread machine does not change.

Alternative: a `holding` status. It names the state exactly, but every reader that today treats `running` as "busy" (storage cleanup's active sessions, sandbox idle stop, the factory's wait, the sidebar, the composer) would have to learn it, which is the problem this change removes. What distinguishes "agent thinking" from "command running" is already in the jobs collection, and the thread view reads it there.

### 2. The hold is decided once, in `handleResult`

After the result event is resolved and before anything is written:

```
held = event is COMPLETE && threadHasHoldingJob(threadId)
```

When `held`:

- status is not written; `cost` is; `completedAt` is not;
- no stage move, no changed-files summary;
- the bus emits `agent:turn-ended` instead of `agent:completed`;
- the browser gets `agent:result` with `status: 'running'` and `held: true`.

`agent:result` is still sent because the client uses it to close the streamed turn (cost, buffered messages, the dequeued-message flush). With `status: 'running'`, `wsEventToMachineEvent` yields no transition, `deriveEffects` and `pushAgentResult` already ignore a status that is not `completed` / `failed` / `error`, and `continuesAutomatically` is not needed for this case. The `held` marker lets the result handler skip the "invalid result" warning, the project refresh and the toast explicitly instead of by accident.

A failed lookup of the thread's jobs answers "not held": the run is announced as before rather than left `running` with nothing to end it.

Alternative: write `completed` and add the exception to the remaining readers. That is the current design; it failed at the desktop notification.

### 3. `agent:completed` means the run ended; `agent:turn-ended` is new

Each listener is assigned by what it needs (confirmed against the code, task 1.2):

| Listener              | Where                                                                                 | Event                                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| queue drain           | `handlers/agent-completed-queue-handler.ts` (`agentCompletedQueueHandler`)            | `agent:completed` (it already refuses while a job runs)                                                                                  |
| pipeline agent step   | `git-pipelines/agent-completion.ts` (`waitForAgentCompletion`)                        | `agent:completed`                                                                                                                        |
| comment handler       | `handlers/comment-handler.ts`                                                         | `agent:completed`                                                                                                                        |
| git status refresh    | `handlers/agent-completed-git-status-handler.ts`                                      | both (the working tree changed in the turn)                                                                                              |
| git watcher stop      | `handlers/git-watcher-lifecycle-handler.ts` (`gitWatcherStopOnAgentCompletedHandler`) | `agent:completed` (the command may still write files)                                                                                    |
| `AgentEventRouter`    | `agent-event-router.ts` (`agentCompletedListener`)                                    | the run's span ends on both; the `turn_outcome` thread event ("how the run for the latest user message ended") only on `agent:completed` |
| `forgetFinishedStart` | `agent-lifecycle.ts`                                                                  | both (per-process state)                                                                                                                 |

The table first said "`AgentEventRouter` bookkeeping on both"; the code showed its listener does two things, and the turn outcome is the run's.

The `completedEmitted` idempotency set is cleared on a held turn so the real end can emit.

A live provider session that continues after a held turn's result (`reopenContinuedTurn`) finds the thread `running`: it only clears the result flags, so the new turn's result is not dropped as a duplicate.

### 4. One writer ends a held thread: `settleHeldThread`

In `agent-job-manager.ts`, replacing `settleJobs`:

```
settleHeldThread(threadId, cause: 'command-gone' | 'wake-failed' | 'turn-ended')
  if a wake of the thread is starting its agent, or a settle is in progress → return
  if a turn is open → return                     // its end decides
  if threadHasHoldingJob(threadId) → return      // still held
  ended = AgentEventRouter.completeHeldRun(threadId)
    // only from a stored `running`: status completed, completedAt, stage
    // in_progress → review, changed-files summary, agent:status to the
    // browser, agent:completed on the bus
  if not ended → emit thread:jobs-settled        // the thread had already ended: drain the queue
```

Callers: `cancelJob`, `releaseJob`, the failed `wakeAgent` in `onTerminal`, and the end of a held turn (Decision 5). The job manager reaches the runner through a small port (`HeldRunPort`: `isTurnOpen`, `complete`) that `agent-runner.ts` registers, because the end of a run needs the run's state (`completedEmitted`, the summary) and the agent runner already imports the job manager.

The browser gets `agent:status`, not `agent:result`: a thread that ended because its command was cancelled is not announced as "Agent finished".

**"A turn is open" is not "the agent is running".** `isAgentRunning` says a process is alive, and a provider that keeps its process warm after a turn (ACP) is alive with no turn. A settle that waited for it would leave a cancelled command's thread `running` for as long as the process idles. `isTurnOpen` is a live process that has not delivered its result.

**No compare-and-set (deviation from the first draft).** The runner writes thread fields through `data:update_thread`, which has no expected-status guard, and adding one is a new data operation that an older server would not answer, against the either-order deploy. The transition is instead serialized per thread in the runner process (`settling`, `waking`), which is the only writer of it: the server only writes a `running` thread's status in `markAndListStaleThreads`, when that runner process has restarted. A compare-and-set on the data channel is worth its own change (it would also serve `handleResult` and the stop handler, which read and then write today).

**Stop (deviation from the first draft).** The inventory found that Stop already ends a thread with no agent process: `orchestrator.stopAgent` emits `agent:stopped` with or without a process, and that handler computes `STOP` from the stored status and writes `stopped` with the run's end effects. So `settleHeldThread` has no `stop` cause. `stopThread` cancels the commands with `threadStopped`, which only drains the queue (`thread:jobs-settled`, as before), so a cancel never writes `completed` under a stop in progress.

**`thread:jobs-settled` stays, narrower.** It is emitted only for a thread that had already ended when its command stopped holding (Stop). A held thread that ends with its command drains the queue through `agent:completed`. Exactly one of the two is emitted per settle, so the queue never drains twice.

Alternative for `wake-failed`: `failed`. The command itself succeeded or failed on its card; the thread's last turn completed. `completed` keeps today's outcome, and the failure is logged.

### 5. The race between a turn ending as held and its command going away

A command cancelled while its agent's turn is ending as held finds a turn open (or a settle in progress) and returns, and would leave the thread `running` with nothing to end it. `endHeldTurn` therefore calls `settleHeldThread(threadId, 'turn-ended')` once, after the held turn's bookkeeping, when the result is recorded and the turn no longer counts as open. If a command still holds, it returns; if not, it ends the thread.

The same re-check covers a job that ended during the turn: it is still stored as `running` (`completionWaitsForTurn`), so the thread is held, and the next scan wakes the agent.

### 6. From the command's end to the agent's start

Nothing to add: the thread is already `running`, `wakeAgent` starts the agent with `START` (a self-transition from `running`), and the gap the factory's `WAKE_GRACE_MS` covers no longer exists for commands. The grace stays for watchers and for runners that are not updated.

### 7. Runner restart

The server's stale-thread marking skips a `running` thread that has a job with `status = 'running'` and `kind != 'service'`. After the restart the scanner reads the job: alive → the thread keeps waiting; gone → `killed`, `onTerminal`, the agent is woken with that verdict. A thread whose agent was mid-turn at the crash and also has a running command is skipped too, and resumes when the command ends; this is a later resume than `interrupted` would give, accepted because the alternative (marking it `interrupted` while its command runs) is today's wrong status again.

A runner that never comes back leaves the thread `running`; the client already shows `runner_offline` for a running thread on an offline runner, and the factory's 24-hour stale limit still applies.

### 8. Code that reads `running` as "a turn is open"

The inventory (task 1.1). Each reader of a stored `running` status, and what it does for a held thread:

| Reader                                                                                                                                                | For a held thread                                                                   | Verdict                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `thread-service/messaging.ts` `stopThreadImpl`                                                                                                        | stops the agent (records `stopped` with no process too) and cancels the commands    | handled (Decision 4)                                                                                 |
| `messaging.ts` `isTurnInFlight` / `decideFollowUpDelivery`                                                                                            | `waitsForJob` runs first: the follow-up queues, nothing is steered                  | no change                                                                                            |
| `thread-service/rewind.ts`                                                                                                                            | refuses with "Stop the agent before rewinding"                                      | correct: Stop ends the hold                                                                          |
| `agent-lifecycle.ts` `pickStartEvent` (the wake)                                                                                                      | `START` from `running` is a self-transition                                         | no change                                                                                            |
| `agent-message-handler.ts` `reopenContinuedTurn`                                                                                                      | cleared the result flags only for `completed` / `failed`                            | fixed (Decision 3)                                                                                   |
| `agent-lifecycle.ts` adoption after a hot reload                                                                                                      | marks `interrupted` a `running` thread whose adopted process had exited             | dev-only (`bun --watch`), and a held thread's process is normally not in the snapshot; left          |
| `thread-lifecycle-machine.ts` (`AGENT_STARTED` → stage `in_progress`)                                                                                 | the wake moves a `review` thread back to `in_progress`; a held thread never left it | no change                                                                                            |
| idle reaper (`orchestrator.getIdleCandidates`)                                                                                                        | reaps a warm process after its result, no status change                             | no change                                                                                            |
| server `markAndListStaleThreads`                                                                                                                      | marked `interrupted` and resumed with `continue`                                    | fixed (Decision 7)                                                                                   |
| server `markStaleThreadsInterrupted`                                                                                                                  | no caller in the server or the runner                                               | not reachable                                                                                        |
| storage cleanup (`ACTIVE_THREAD_STATUSES`, `@funny/shared/worktree-cleanup`), `thread-workspace-cleanup.ts`, `project-runners.ts` (`ACTIVE_STATUSES`) | active: the checkout is kept, the agent is stopped when its runner loses access     | correct, and better than `completed` was                                                             |
| sandbox idle sweeper (`thread-sandboxes/idle-sweeper.ts`)                                                                                             | active: the sandbox is not stopped under a running command                          | correct; with `completed` it could be stopped (not verified in a run)                                |
| factory `factory-thread-waits.ts` `look`                                                                                                              | not terminal: the step waits, bounded by the 24 h stale limit                       | no change; tested                                                                                    |
| factory `quietAnswer` (`quietAnswerMs`)                                                                                                               | a `running` thread whose last message is an answer for 10 min is `idle`             | only the triage and review waits use it, and read-only threads have no tool to start a command; left |
| `notifyTerminalStatusPersisted` (automation runs, factory, flow setup)                                                                                | fires on a terminal status write: not for the held turn, once at the settle         | correct                                                                                              |
| `web-push.ts`, `client-core` `deriveEffects`                                                                                                          | ignore a result whose status is not `completed` / `failed` / `error`                | no change; tested                                                                                    |

The unpushed `factory-runner-interruption` commit (`678ef146c`) makes the factory's wait treat `interrupted` as not terminal and resume the thread. It does not touch stale marking, and this change does not touch its files: a held thread is simply never `interrupted`, so that path is not taken for it. The new factory wait tests are in their own file to keep the two merges apart.

### 9. The client

The result handler treats a `held` result as the end of a turn, not of a run: it applies the cost, flushes a message dequeued for the turn and returns before the refresh, the read mark and the toast. `isThreadHeldByJob` and `heldByJob` stay until every runner is updated, then go, with the `ENDED_STATUSES` set.

The thread view draws the command's wait (`CommandWaiting`, with "Don't wait for this") only when no turn is open: during a turn the working line is the only one (an existing rule, with its test). It read that from the status, which no longer tells a held thread from a turn that is open with its command running. The client now keeps which threads have a turn open, as far as the tab has seen (`stores/open-turn-store.ts`: set by `agent:status` running and by an assistant message, cleared by any result or other status), and the view hides the command only for those. A tab that loaded after the turn started knows nothing and shows the command: a held thread lasts as long as its command, a turn with a running command usually seconds.

## Risks / Trade-offs

- [A held thread that nothing ends stays `running`] → Every way a command stops holding calls `settleHeldThread`; Decision 5 covers the turn-end race; the scanner turns a lost process into `killed` and a wake. A test drives each path, and two metrics count held turns (`thread.held_turn`) and settlements by cause (`thread.held_settled`).
- [A provider that keeps its process warm delays the wake] → The job scanner waits for `isAgentRunning` to be false before it records a command's end (`completionWaitsForTurn`, unchanged), so for such a provider the wake waits for the idle reaper, as it did before; the thread now reads `running` for that time, which is what it is. Moving that check to `isTurnOpen` is a separate change: it decides when a wake may start, not what the status is.
- [A listener of `agent:completed` that needed the turn's end is starved during a long command] → Decision 3's table is reviewed listener by listener with a test per row.
- [The mid-turn crash with a running command resumes late] → Accepted (Decision 7); the command's end wakes the agent.
- [`Agent is working` timers and "turn in flight" checks read the stored status] → the inventory task; the thread view already distinguishes the wait from running jobs.
- [An agent starts a dev server as a command, not a service] → unchanged from today: the thread looks working until "Don't wait for this"; with this change that button also ends the thread.

## Migration Plan

No schema migration. Either order works:

1. **Runner first.** Old clients receive `agent:result` with `status: 'running'`: no transition, no toast. Their masks are unused.
2. **Server + client first.** Old runners still store `completed` with `continuesAutomatically`; the kept masks and the `deriveEffects` check show the thread as working.

The masks are removed in a later commit, once the production and local runners run the new version. Rollback is a redeploy of the previous runner: threads held at that moment stay `running` until their command ends and the old code wakes the agent, whose turn then ends normally.

## Open Questions

- Whether a thread should store that its turn ended (a held thread and a turn open with its command running are both `running`). The thread view would then not depend on what the tab saw (Decision 9), and the sidebar could tell "agent thinking" from "command running".
- A compare-and-set for a thread's status on the data channel (Decision 4).
