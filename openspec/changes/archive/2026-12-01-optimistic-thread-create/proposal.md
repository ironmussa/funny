# Proposal

## Why

Creating a thread in a grid cell passes through four screens: the compose form, a
"Preparing…" view, an empty cell with a spinner (about 380 ms), and finally the
thread's column. Measured on 2026-12-01: the prompt box moves from y=382 to y=408, the
user's message from y=71 to y=64, and the header appears at once. The "Preparing…" view
is an imitation of the column, kept in step with it by hand, and every difference
between the two (branch bar, status dot, title, placeholder) is a jump. It exists
because the thread's id is minted on the runner, so until `POST /api/threads` answers
(1.7 s in the measurement) the real column has no thread to show.

If the browser chooses the id, it can show the real column, under the final id, the
moment the user sends, and the server's answer fills that same column. Two states:
compose, then the thread.

## What Changes

- The thread create requests (`POST /api/threads`, `POST /api/threads/idle`) accept an
  optional client-chosen `id`. The server checks its format and that no thread has it,
  before any runner work, and refuses otherwise (`400 invalid-thread-id`,
  `409 thread-id-taken`). The runner creates the thread under that id. Callers that send
  none (automations, the issue factory, the public API, forks) keep runner-minted ids.
- Registering a created thread on the server no longer overwrites a row that belongs to
  another user: an id that exists under another owner is refused.
- The web client, when a grid cell sends a new thread, chooses the id, puts an
  optimistic thread under it (row and payload, with the user's message and a
  `pending` status) and shows the real thread column in the cell at once. The column is
  inert until the server confirms the thread (no follow-up, stop, share or thread
  actions). The server's thread replaces the optimistic one in place; agent events that
  arrive before the answer land on it.
- On failure, the optimistic thread is removed, the cell returns to the compose form
  with the prompt as typed, and an error toast says why.
- The grid cell's "Preparing…" view, its provisional header and bar, and the
  payload-preload step before the column mounts are removed.

## Capabilities

### New Capabilities

- `optimistic-thread-create`: a client-chosen thread id on create (validation,
  uniqueness, ownership) and the grid cell going from compose straight to the thread's
  column, with confirmation and rollback.

### Modified Capabilities

(none)

## Impact

- `packages/runtime`: `createThreadSchema` / `createIdleThreadSchema` gain `id`; the
  id is used in place of `nanoid()` for project, idle and scratch threads.
- `packages/server`: `routes/threads.ts` create handler (format and uniqueness check,
  sandbox path included), `services/thread-registry.ts` (`registerThread` ownership),
  `modules/threads` creation use case (the `createdThreadId` brand now also covers a
  requested id the runner echoed back).
- `packages/shared`: an id format helper (`isThreadId`, `newThreadId`) usable in the
  browser.
- `packages/client`: `lib/api/threads.ts`, `hooks/use-thread-creation.ts`,
  `components/thread/NewThreadInput.tsx`, `components/live-columns/EmptyGridCell.tsx`,
  `LiveColumnsView.tsx`, `ThreadColumn.tsx`, a thread insert action in `data/threads/`
  and the optimistic payload in `stores/`. `load-thread-for-column.ts` is removed.
- The thread view outside the grid (`ThreadView` and its "Preparing…" view) is not
  changed: it is to be deprecated in favor of a one-column grid (separate change), so
  the optimistic create is built for the grid only.
