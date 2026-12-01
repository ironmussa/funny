# Design

## Context

Today the runner mints every non-sandbox thread id with `nanoid()`
(`runtime/services/thread-service/create-context.ts`, `create-idle.ts`,
`create-scratch.ts`) and persists the row through `data:create_thread`. The server
mints sandbox ids (`sandbox-thread-wiring.ts`). The server's create use case
(`modules/threads/application/create-thread.ts`) reads the id back from the runner's
answer, brands it (`createdThreadId`) and calls `threadRegistry.registerThread`, an
upsert on `threads.id` with no owner check. A duplicate id fails only at the
`data:create_thread` insert, after a worktree may exist.

On the client, the grid cell's compose form (`NewThreadInput` inside `EmptyGridCell`)
shows `ThreadPreparationView` during the request, then preloads the payload
(`load-thread-for-column.ts`) and hands the id to `LiveColumnsView.assignThreadToCell`,
which mounts `ThreadColumn`. `ThreadColumn` renders a spinner until
`threadDataById[id]` exists. WS handlers apply events to any thread present in
`threadDataById` (`thread-ws-handlers/shared.ts`).

## Goals / Non-Goals

**Goals:**

- The grid cell renders `ThreadColumn` for the final id from the send onwards.
- Ids stay unique and unguessable; a requested id cannot touch another user's thread.

**Non-Goals:**

- The thread view outside the grid (`ThreadView`, its `pendingPrompt` navigation state
  and `ThreadPreparationView`). It is to be deprecated: a single thread becomes a
  one-column grid (separate change). Nothing here is built to serve it, and its
  create path is left as is until it goes.
- Idempotent retry (repeating a create with the same id returning the first thread).
  A repeat is `409`.
- Kanban, mobile, the browser panel's send dialog and backlog-on-leave keep runner ids.

## Decisions

### The id is a 21-character nanoid made in the browser

`newThreadId()` in `@funny/shared` (browser-safe) uses `crypto.getRandomValues` with
nanoid's alphabet; `isThreadId()` checks `^[A-Za-z0-9_-]{21}$`. Same format as runner
ids, so nothing downstream (branch names use `id.slice(0, 6)`, URLs, logs) changes.
126 random bits make a collision an attack, not an accident. Alternative, a UUID:
rejected, it differs from every existing id and makes branch suffixes less varied.

### The server checks the id before routing; the registry refuses foreign rows

`handleCreateThread` (and the sandbox path) validate the format and look the id up in
`threads` (any owner) before resolving a runner: `400 invalid-thread-id`,
`409 thread-id-taken`. Answering 409 for another user's id reveals only that an
unguessable string exists. The runner schemas accept `id` (same regex) and use it in
place of `nanoid()`; the runner needs no lookup of its own because the server checked.

The window between the check and the insert is closed in two places:
`data:create_thread` already fails on the primary key, and `registerThread` changes from
an unconditional upsert to "insert, or update only when the existing row has the same
`user_id`", failing otherwise. Alternative, a reservation row inserted before the
runner call: rejected, it needs a new table and cleanup for a race that only the id's
owner can trigger.

The `createdThreadId` brand stays the single minting point: it brands the id from the
runner's answer, as today (see Risks for an answer whose id differs from the requested
one).

### The optimistic thread lives under the final id in the existing stores

On send, the cell builds a `ThreadWithMessages` (`status: 'pending'`, project, mode,
model, provider, permission mode, branch from the compose form, title from the prompt's
first line, one optimistic user message) and writes it to `threadDataById[id]`, and a
matching row to the threads collection through a new `data/threads` insert action
(synced write, flagged `optimistic: true` on the payload, not persisted). It calls
`registerLiveThread(id)` with that payload present, so the column's own register finds
it and WS events apply. Then it assigns the id to the cell, and only then sends the
request.

When the request answers, `adoptCreatedThread` upserts the server's row (which clears
the `optimistic` flag), and the live registration's fetch replaces the payload; the
optimistic user message is swapped for the server's one by the existing optimistic
message reconciliation. Because the key never changes, `ThreadColumn` is not
re-mounted.

Alternative, a temporary key swapped for the real id: rejected, it re-mounts the
column (the jump this change removes) and drops events that arrive for the real id
first.

### The column is inert while `optimistic` is set

One predicate, `isUnconfirmedThread(thread)` in `lib/thread-variant.ts`, gates the
prompt (disabled), the ⋮ menu, share, stop and git status fetches
(`canFetchGitStatus`). No call site reads the flag directly.

### Failure rolls back through the cell

The cell keeps the submitted prompt and options until the request settles. On error it
removes the payload and the row (`unregisterLiveThread`, the collection delete), clears
the cell assignment, and remounts the compose form seeded with the prompt. The toast
reuses the create error messages already shown today.

## Risks / Trade-offs

- [Optimistic fields differ from the server's (title capitalization, branch name of a
  worktree)] → they change in place in the same element; no element appears or
  disappears, so nothing moves. The measurement in tasks verifies it.
- [Worktree creation takes several seconds with status `pending`] → the column shows
  the agent-working indicator as it does today for a pending thread; setup progress
  events already arrive by WS for the id.
- [A stale optimistic row if the tab closes mid-request] → it is never persisted;
  the next load comes from the server.
- [An old runner strips `id` (zod's default) and mints its own] → runners advertise no
  capabilities, so the server does not fail on a mismatch: it registers and returns
  the runner's id, and logs `thread.create.id_ignored`. The client, seeing a different
  id in the answer, drops its optimistic thread and assigns the cell to the returned
  id: the old behavior (one remount), never a broken create. The ownership refusal in
  `registerThread` still holds for whatever id the runner reports.

## Migration Plan

Any deploy order is safe: a new client against an old runner degrades as above; an old
client sends no `id`. Deploy server and runner, then the client. Rollback: revert the
client; server and runner changes are inert without an `id`.
