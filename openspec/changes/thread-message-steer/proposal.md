# Proposal

## Why

`funny_send_to_thread` always queues a message behind the receiver's running turn. A coordinator
that must correct a worker in the middle of its turn (a safety instruction, a wrong direction)
cannot: the worker reads it when the work is already done. The tool's answer makes it worse, since
it says the message "is being delivered" when it only waits in a queue.

## What Changes

- `funny_send_to_thread` takes an optional `mode`, with the names of the project's follow-up
  setting: `queue` (default, as today), `steer` (redirect the running turn, same process and
  session) and `interrupt` (stop the turn and start one with the message).
- `steer` and `interrupt` are accepted only between a thread and one it started with
  `funny_spawn_thread`, in both directions. Any other pair is refused with the reason.
- The receiver keeps its protections: a question, a plan or a permission it waits for is never
  answered, a Claude turn thinking at `xhigh` or `max` is never cut, and a message that cannot
  redirect the turn waits in the queue. No message is lost.
- The tool answers what really happened: started, redirected, interrupted, queued (and why), held,
  or not confirmed.
- The running turn that a steer cuts no longer marks its thread as failed, for the owner's own
  steer too.
- Out of scope: modes for a message the owner releases from hold, and any change of the owner's own
  follow-up modes.

## Capabilities

### Modified Capabilities

- `thread-to-thread-messages`: delivery modes, who may use them, and the outcome the sender reads.

## Impact

- `packages/core` (orchestrator, Claude process), `packages/runtime` (message delivery, tool),
  `packages/server` (thread messages), `runner.v2` `SendToThread.mode`. No database migration.
- Server and runner are deployed apart: each accepts the other's older version.
