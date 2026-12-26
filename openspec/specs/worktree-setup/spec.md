# worktree-setup Specification

## Purpose

How a runner prepares a new worktree and runs heavy commands (installs, tests, typechecks): named per-project queues so they do not all run at once, the project's setup settings, required setup, and threads whose agent waits until they are started.

## Requirements

### Requirement: Heavy commands run through named per-project queues

A runner SHALL run at most the queue's limit of commands at a time per project and queue name; further commands of that project and queue SHALL wait and start in arrival order as running ones end. Commands of different projects, or of different queues, SHALL NOT wait for each other. A command that ends in any way (success, failure, timeout, throw, cancellation) SHALL free its place.

#### Scenario: Third command waits for a free place

- **WHEN** a project's `setup` queue has a limit of 2 and three worktree setups of it reach their `postCreate` commands at the same time
- **THEN** two run at once, and the third runs only after one of the first two ended

#### Scenario: Other projects are not held

- **WHEN** a project's `setup` queue is full and a thread of another project reaches its `postCreate` commands
- **THEN** the other project's commands run at once

#### Scenario: A failed command frees its place

- **WHEN** a queued command fails or times out
- **THEN** its place is given to the next waiting command

### Requirement: Which queue a command uses

A `postCreate` entry SHALL be either a command string, which uses the `setup` queue, or an object `{ "cmd": string, "queue"?: string }` that names its queue. The regression proof's setup commands SHALL use the same queues as the head checkout's `postCreate` entries (the flow's `setup_command` uses `setup`). Every run of `funny_run_checks` SHALL use the `checks` queue, synchronous or in the background, for as long as its process runs. The checkout, port allocation, `.env` copy and Claude asset sync SHALL NOT wait in any queue.

#### Scenario: A named queue

- **WHEN** `postCreate` is `[{ "cmd": "bun install", "queue": "install" }, "bun run codegen"]` and `setup.queues.install` is 1
- **THEN** `bun install` waits for the project's `install` queue (one at a time) and `bun run codegen` for its `setup` queue

#### Scenario: Agents' checks are queued

- **WHEN** `setup.queues.checks` is 2 and three agents of one project call `funny_run_checks` for tests at the same time
- **THEN** two run and the third runs when one ends; its summary says how long it waited (a background run answers at once with its place in the queue and starts its job when a place frees)

#### Scenario: Regression proof shares the setup queue

- **WHEN** a regression proof prepares its checkouts while worktree setups of the same project fill the `setup` queue
- **THEN** the proof's setup commands wait for a place like the worktree setups

### Requirement: A waiting command shows its place

While a worktree setup command waits for its place, its thread SHALL show a setup step that says it is waiting, its queue, and its place (for example "Waiting for setup (2nd in queue)"), updated as the queue moves; the step SHALL complete when the command starts. The runner SHALL answer, for a thread being set up, whether it waits in a queue and its place.

#### Scenario: Place updates as the queue moves

- **WHEN** a setup command waits third in line and the command ahead of it ends
- **THEN** its step says it is 2nd in queue

### Requirement: Setup settings in `.funny.json`

The project's `.funny.json` SHALL accept a `setup` object with `concurrency` (integer 1–16, default 2: the `setup` queue's limit), `timeoutMs` (integer 10 000–1 800 000, default 120 000: how long one `postCreate` command may run), `retries` (integer 0–3, default 1: how many more times a failed `postCreate` command runs) and `queues` (an object of queue name to integer limit 1–16; `checks` defaults to 2, any other unnamed queue to 1). A value outside its range or of the wrong type SHALL be ignored in favor of its default, without discarding the rest of the file. Saving the project's configuration from the settings screen SHALL keep the `setup` object and the queue of each `postCreate` entry.

#### Scenario: Longer timeout

- **WHEN** `setup.timeoutMs` is 300000 and `bun install` takes 200 s
- **THEN** the command completes and the setup has no error

#### Scenario: A failed command runs again

- **WHEN** `setup.retries` is 1 and a `postCreate` command fails once, then succeeds
- **THEN** the setup has no error, and the step shows the second attempt

#### Scenario: Invalid value falls back

- **WHEN** `setup.concurrency` is 0
- **THEN** the `setup` queue's limit is 2 and the project's other settings still apply

#### Scenario: Editing commands keeps their queues

- **WHEN** a member edits the text of a `postCreate` entry that names the `install` queue in the settings screen
- **THEN** the saved entry keeps `"queue": "install"`

### Requirement: Required setup

A thread created with `requireSetup` SHALL NOT start its agent when a `postCreate` command of its new worktree still fails after its retries. The thread SHALL end as failed, and its stored worktree record SHALL say "Worktree setup failed:" followed by the failing command and its error. A thread created without `requireSetup` SHALL keep starting its agent after a failed setup, as before.

#### Scenario: Required setup fails

- **WHEN** a thread with `requireSetup` has a `bun install` that times out on every attempt
- **THEN** the thread fails without its agent starting, and its worktree record names `bun install` and the timeout

#### Scenario: Ordinary thread keeps best effort

- **WHEN** a member's worktree thread (no `requireSetup`) has a failed `postCreate` command
- **THEN** its agent starts in the worktree and the setup's activity is marked failed

### Requirement: Thread with its agent held

A worktree thread created with `holdAgent` SHALL prepare its worktree (with its setup queued as any other) and then wait as `idle` with its worktree, without starting an agent and without storing a first message. Its agent SHALL start when its first message is sent, in that worktree, without preparing it again.

#### Scenario: Held then started

- **WHEN** a thread is created with `holdAgent` and its setup succeeds, and later a message is sent to it
- **THEN** no agent runs until the message, and then the agent starts in the prepared worktree with that message

### Requirement: A deleted thread leaves the queue

A setup command whose thread was deleted while it waited SHALL NOT run once its turn comes; it SHALL give its place to the next command.

#### Scenario: Thread deleted while waiting

- **WHEN** a thread waiting for setup is deleted and then its turn comes
- **THEN** its commands do not run and the next waiting command starts
