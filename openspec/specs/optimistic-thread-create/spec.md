# optimistic-thread-create Specification

## Purpose

Lets the browser choose a new thread's id when it creates one, so a grid cell shows the
real thread the moment the user sends, with no intermediate screen, while the server
keeps every id unique and every thread with its owner.

## Requirements

### Requirement: A create request may carry the new thread's id

The thread create requests (`POST /api/threads` and `POST /api/threads/idle`, for
project, scratch and sandbox threads) SHALL accept an optional `id`. When present, the
created thread SHALL have exactly that id, and the response SHALL be that thread. When
absent, the id SHALL be chosen as before. Callers that do not send one (automations,
the issue factory, the public API, forks) SHALL be unaffected.

#### Scenario: Requested id is used

- **WHEN** a user creates a thread with `id` = `V1StGXR8_Z5jdHi6B-myT`, a value no thread has
- **THEN** the response's thread has id `V1StGXR8_Z5jdHi6B-myT`, and the thread is stored, listed and reachable under that id

#### Scenario: No id is sent

- **WHEN** a user creates a thread without `id`
- **THEN** the thread is created with a newly generated id, as before this change

### Requirement: A requested id is well formed and unused

The server SHALL accept a requested id only if it is 21 characters from `A-Z a-z 0-9 _ -`.
Otherwise it SHALL answer `400` with error `invalid-thread-id`. It SHALL refuse an id
that any thread already has, whoever owns it, with `409` and error `thread-id-taken`.
Both checks SHALL happen before any request reaches a runner, so a refused create
leaves no worktree, branch, sandbox or agent behind.

#### Scenario: Malformed id

- **WHEN** a create request carries `id` = `../etc` or an id of 20 characters
- **THEN** the server answers `400 invalid-thread-id` and no runner receives the request

#### Scenario: Id of another user's thread

- **WHEN** user A sends a create request whose `id` is the id of a thread owned by user B
- **THEN** the server answers `409 thread-id-taken`, user B's thread is unchanged, and no runner receives the request

#### Scenario: Id the same user already used

- **WHEN** a user repeats a create request with the id of their own existing thread
- **THEN** the server answers `409 thread-id-taken` and no second thread or worktree is made

### Requirement: Registering a created thread never takes over another user's thread

When the server records a thread a runner created, it SHALL NOT change the owner, runner,
project or any other field of an existing thread that belongs to a different user. Such
a registration SHALL fail, and the create SHALL answer an error.

#### Scenario: Concurrent create with a taken id

- **WHEN** a runner reports a created thread whose id already exists under another user (the check before the runner was passed by a race)
- **THEN** the existing thread keeps its owner and fields, and the create fails with an error

### Requirement: A grid cell shows the thread itself as soon as the user sends

When a user sends a new thread from a grid cell, the cell SHALL show that thread's
column at once: its header (project, title from the prompt), the user's message and the
follow-up prompt box, in the same positions they keep once the server confirms the
thread. There SHALL be no intermediate view (no "Preparing…" screen and no loading
spinner) between the compose form and the column, and the column SHALL NOT be
re-mounted when the server's thread arrives.

#### Scenario: Send from a grid cell

- **WHEN** the user sends a prompt from a grid cell's compose form
- **THEN** in the next frame the cell shows the thread column with the user's message, and the prompt box, the message and the header do not move when the server's answer arrives

#### Scenario: Agent output before the create answer

- **WHEN** the agent's first events reach the browser before the create request answers
- **THEN** they appear in the cell's column

### Requirement: An unconfirmed thread cannot be acted on

Until the server confirms the created thread, its column SHALL NOT offer follow-up
messages, stop, share, thread actions (the ⋮ menu) or git actions, and the thread SHALL
NOT be offered by actions elsewhere in the client that send requests about it.

#### Scenario: Prompt while pending

- **WHEN** the column shows a thread the server has not confirmed yet
- **THEN** its prompt box and its thread actions are disabled, and become available once the server's thread arrives

### Requirement: A failed create returns the cell to the compose form

If the create request fails, the client SHALL remove the unconfirmed thread from every
list and store, return the cell to its compose form with the prompt as the user typed
it and the same project, and show an error naming the reason.

#### Scenario: Runner offline

- **WHEN** the create answers `502` because the user's runner is offline
- **THEN** the cell shows the compose form with the typed prompt, the thread is in no list, and an error toast is shown
