# Proposal

## Why

When an agent starts a command with `funny_run_command` and ends its turn, the thread is stored as `completed` although its run is not over: the command's end starts the agent again. Every reader of the status then has to know about the exception. The thread view, the composer, the status icons, the toast, Web Push and the factory's wait each carry their own mask, and the one reader that had none (the desktop notification) announced "Agent finished" in the middle of a run. A reader added tomorrow has the same bug by default.

Two gaps remain even with every mask in place:

- Between the command's end and the agent's start there is no running job and no running agent, so the thread shows `completed` for a moment. The factory covers it with a two-minute grace; the client does not.
- The kanban stage moves to `review`, the changed-files summary is frozen and `completedAt` is written at the end of a turn that was not the end of the run.

## What Changes

- A turn that ends successfully while a command of the thread still runs does **not** end the run: the stored status stays `running`, and the run's end effects (stage to `review`, `completedAt`, the changed-files summary, the runner's `agent:completed` event, "finished" notifications) wait for the real end. A `service` job never holds a thread, as today.
- The held thread ends in one of three ways: the agent's next turn ends with no command running (`completed` / `failed`), the user stops the thread (`stopped`, through the agent's stop as before), or the last holding command is cancelled, released to a service, or fails to wake the agent (`completed`, one settlement).
- No instant without a holder: a thread stays `running` from the command's end to the agent's start.
- A runner restart keeps a held thread `running` while its command is still recorded as running; the command's end (or its loss) wakes the agent as today.
- The client reads the stored status. The masks (`isThreadHeldByJob`, the `heldByJob` argument of `getDisplayThreadStatus`) stay one release as a fallback for runners that are not updated, then are removed.
- `continuesAutomatically` on `agent:result` keeps its one remaining meaning: a queued follow-up is next.
- Not changed: a turn that ends `waiting` (the user's turn) or `failed`; the factory's wait for watchers and its grace; the queue of follow-ups behind a command.

## Capabilities

### New Capabilities

- `thread-command-hold`: the stored status of a thread whose agent ended its turn while one of its commands runs, how that thread ends, and what is announced when.

### Modified Capabilities

None. `job-check-ins` (not archived) describes how the thread view shows the wait and how a follow-up queues; those requirements hold unchanged.

## Impact

- **Runtime**: `agent-message-handler.ts` (`handleResult`), `agent-job-manager.ts` (`onTerminal`, `settleJobs`, `cancelJob`, `cancelThreadJobs`, `releaseJob`), the stop path of `thread-service`, `agent-completed-queue-handler.ts`, startup recovery.
- **Server**: stale-thread marking (`markAndListStaleThreads`), `factory-thread-waits.ts` (no behavior change; a test for the new stored status), `web-push.ts`.
- **Shared**: `WSResultData` (a `held` marker on a held turn's result); no new thread status and no change to the thread machine.
- **Client**: `result-handler.ts`, `thread-utils.ts`, `ThreadConversation.tsx`, `ThreadStatusPin.tsx`, `MessageStreamStatusTail.tsx`; `client-core` `deriveEffects`.
- **Deploy**: runner and server are deployed separately; each side works with the other's old version (see design, Migration Plan).
