# Start a thread on another runner, with the owner's approval

## Why

`funny_spawn_thread` with `project` was refused when another of the owner's runners serves the
project. The agent could only print the prompt for the user to paste in a new thread by hand.

The refusal protects something real: a dedicated runner is an isolated machine, and a prompt that runs
on another machine is close to a command there. But the owner may well want it, and only they can say.

## What Changes

- The agent's call stores a **spawn request** instead of being refused, and the thread shows a card
  with the project, the runner and the whole prompt. Nothing starts until the owner approves.
- Approving starts the stored request on the project's runner, with every other check made again. The
  agent is told how the request ended.
- Messages from a parent to a child on a runner its own runner does not reach are held, like any
  other thread's: the owner approved one prompt, not every later one. The child still answers directly.

## Impact

- New table `thread_spawn_requests`, tRPC group `spawnRequests`, `server/services/spawn-requests/`.
- `agent-spawn-thread.ts`, `thread-message-service.ts`, the `funny_spawn_thread` tool and its card.
