## ADDED Requirements

### Requirement: A run prepares its worktree without an agent slot

Before a run's implement agent starts a new worktree thread on the run's branch, the run SHALL enter the state `preparing`, which holds no `max_concurrent` slot. In it the factory SHALL have the run's runner create the thread with `holdAgent` and `requireSetup`. When the worktree is ready the run SHALL take a slot (a compare-and-set that succeeds only while the factory runs fewer than `max_concurrent` slot-holding runs), move to `working` and send the agent its prompt. When the setup fails, the run SHALL fail with the reason "The agent thread failed: Worktree setup failed: …". A read-only step on its own thread, a sandbox run, and a later step that follows up on the run's thread SHALL NOT go through `preparing`.

#### Scenario: Slot free during setup

- **WHEN** a factory with `max_concurrent` 2 has two runs whose implement threads are being set up
- **THEN** neither holds a slot, and the factory admits and triages other runs meanwhile

#### Scenario: Ready run waits for a slot

- **WHEN** a run's worktree is ready and two agents already hold the factory's two slots
- **THEN** the run stays `preparing` with no agent running, and starts its agent when a slot frees

#### Scenario: Failed setup fails the run

- **WHEN** a preparing run's `bun install` fails on every attempt
- **THEN** the run fails with a reason that names `bun install`, and no agent started

#### Scenario: Restart while preparing

- **WHEN** the server restarts while a run is `preparing`
- **THEN** the resumed run adopts the thread it created and keeps waiting for its worktree or a slot, without creating another thread

### Requirement: Admission accounts for preparing runs

Runs whose worktree is ready SHALL take free slots before queued runs are admitted. At most `max_concurrent` runs SHALL be `preparing` at once: a queued run SHALL NOT be admitted while slot-holding runs plus preparing runs reach twice `max_concurrent`.

#### Scenario: Ready run before a new admission

- **WHEN** a slot frees while a run's worktree is ready and an issue waits in the queue
- **THEN** the ready run takes the slot and the queued issue keeps waiting

#### Scenario: Preparing budget full

- **WHEN** `max_concurrent` is 2, two runs hold slots and two are preparing
- **THEN** no queued run is admitted until one of them moves on

### Requirement: The board words a preparing run

A preparing run's reason SHALL be decoded once on the server and sent with the run view: "Preparing the worktree", with its place when it waits in its project's setup queue ("2nd in queue"), or "Worktree ready, waiting for a free slot". A preparing run SHALL offer the controls of a run in flight (stop).

#### Scenario: Queue place on the board

- **WHEN** a preparing run's setup waits second in its project's setup queue
- **THEN** the board shows "Preparing the worktree (2nd in queue)"

### Requirement: Worktrees of runs merged outside the factory

When the pull request of a stopped or on-hold run is merged outside the factory, the factory SHALL remove that run's worktrees, keeping any worktree that has uncommitted changes or unpushed commits. Each run's pull request SHALL be checked at most once per such merge, and a runner that cannot answer SHALL leave the worktrees in place.

#### Scenario: Stopped run merged by a person

- **WHEN** a member stopped a run and later merged its pull request on GitHub
- **THEN** the run's clean worktree is removed on a following watcher tick

#### Scenario: Unsaved work is kept

- **WHEN** such a run's worktree has uncommitted changes
- **THEN** the worktree stays
