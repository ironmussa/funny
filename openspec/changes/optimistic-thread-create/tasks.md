# Tasks

## 1. Shared id format

- [x] 1.1 Add `newThreadId()` and `isThreadId()` (21 chars, `A-Za-z0-9_-`, `crypto.getRandomValues`) to a browser-safe `@funny/shared` entry, with unit tests for format and rejection of `../etc`, 20 and 22 characters

## 2. Runtime accepts the id

- [x] 2.1 Add optional `id` (validated with `isThreadId`) to `createThreadSchema` and `createIdleThreadSchema`; schema tests
- [x] 2.2 Use the requested id instead of `nanoid()` in `create-context.ts`, `create-idle.ts` (branch suffix included) and `create-scratch.ts`; tests that a created thread has the requested id and that absent `id` still mints one

## 3. Server checks and ownership

- [x] 3.1 In `routes/threads.ts` `handleCreateThread` (normal, idle and sandbox paths), validate `id` and look it up in `threads` for any owner before resolving a runner: `400 invalid-thread-id`, `409 thread-id-taken`; route tests that the runner is never called on refusal (malformed, another user's id, own existing id)
- [x] 3.2 `handleCreateSandboxThread` / `sandbox-thread-wiring.ts`: use the requested id instead of `newId()`
- [x] 3.3 `thread-registry.registerThread`: insert, or update only a row with the same `user_id`; a row of another user fails and the create answers an error; repository test with two users
- [x] 3.4 When the runner's answer has a different id than the requested one, keep the runner's id, log `thread.create.id_ignored`, and return it; test

## 4. Client: optimistic thread

- [x] 4.1 `threadsApi.createThread` / `createIdleThread` / `createScratchThread` and `use-thread-creation.ts` take an optional `id` and send it
- [x] 4.2 A `data/threads` action that inserts an optimistic row (synced, not persisted) and one that removes it; tests
- [x] 4.3 A store action that seeds `threadDataById[id]` with an optimistic `ThreadWithMessages` (status `pending`, user message with the `optimistic-` prefix, `optimistic: true`) and registers it live; the server row and fetched payload clear the flag; tests that a WS event for the id applies before the create answers
- [x] 4.4 `isUnconfirmedThread(thread)` in `lib/thread-variant.ts`; gate the prompt (disabled), ⋮ menu, share, stop and `canFetchGitStatus` on it; tests

## 5. Client: grid cell goes compose → column

- [x] 5.1 `NewThreadInput` gets a mode for the grid (`onSubmitOptimistic`): it chooses the id, seeds the optimistic thread, calls the cell's handler with the id before sending, and on failure calls a rollback handler with the prompt and options
- [x] 5.2 `EmptyGridCell` / `LiveColumnsView`: assign the id to the cell at send; on failure clear the assignment, remove the optimistic thread and remount the compose form seeded with the prompt and project; on a different id in the answer, drop the optimistic thread and assign the returned id
- [x] 5.3 Remove the grid's "Preparing…" path: `ComposeCell` creating state, `CreatingCellHeader`, the provisional bar in `ThreadPreparationView`, `load-thread-for-column.ts`, `onCreatingChange`; update their tests. On `master` the grid had none of these (they were uncommitted work in another checkout): its only intermediate view was `NewThreadCreatingView` inside `NewThreadInput`, which an optimistic send never renders (the cell becomes the column in the same render). Workflow (`/workflow`) and backlog sends keep the plain path
- [x] 5.4 Component test: sending from a grid cell renders `grid-column-<id>` in the same render, with no `grid-column-loading-*` and no `thread-preparation-view`; a failed create shows the compose form with the typed prompt

## 6. Verify

- [ ] 6.1 `bun run lint`, `bun run typecheck`, affected test suites
- [ ] 6.2 In the running app, create a thread in a grid cell and record the cell frame by frame: compose then column only, prompt box, user message and header at constant y from the first column frame onwards; a runner stopped mid-send returns the compose form with the prompt
- [ ] 6.3 Update `openwiki` (agent execution / thread creation) with the client-chosen id rule
