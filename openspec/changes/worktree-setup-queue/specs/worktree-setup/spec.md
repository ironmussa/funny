# Spec Delta

## Purpose

How a runner prepares a new worktree's setup (the project's `postCreate` commands): a per-project queue so heavy setups do not all run at once, the project's setup settings, and required setup for threads that must not start without it.

## ADDED Requirements

### Requirement: Setup commands run through a per-project queue

A runner SHALL run the `postCreate` commands of at most `setup.concurrency` worktree setups of the same project at a time (default 2). Further setups of that project SHALL wait and start in arrival order as running ones end. Setups of different projects SHALL NOT wait for each other. The checkout, port allocation, `.env` copy and Claude asset sync SHALL NOT wait in the queue. A setup whose project has no `postCreate` commands SHALL NOT wait.

#### Scenario: Third setup waits for a free place

- **WHEN** a project has `setup.concurrency` 2 and three worktree threads of it start their setup at the same time
- **THEN** two run their `postCreate` commands at once, and the third runs them only after one of the first two ended

#### Scenario: Other projects are not held

- **WHEN** a project's queue is full and a thread of another project starts its setup
- **THEN** the other project's setup runs its commands at once

#### Scenario: A failed setup frees its place

- **WHEN** a setup in the queue fails (a command fails, times out or throws)
- **THEN** its place is given to the next waiting setup

### Requirement: A waiting setup shows its place

While a setup waits for its turn, its thread SHALL show a setup step that says it is waiting and its place in the queue (for example "Waiting for setup (2nd in queue)"), updated as the queue moves, and the step SHALL complete when its commands start.

#### Scenario: Place updates as the queue moves

- **WHEN** a setup waits third in line and the setup ahead of it ends
- **THEN** its step says it is 2nd in queue

### Requirement: Setup settings in `.funny.json`

The project's `.funny.json` SHALL accept a `setup` object with `concurrency` (integer, 1–16, default 2), `timeoutMs` (integer, 10 000–1 800 000, default 120 000: how long one `postCreate` command may run) and `retries` (integer, 0–3, default 1: how many more times a failed command runs). A value outside its range or of the wrong type SHALL be ignored in favor of its default. Saving the project's configuration from the settings screen SHALL keep the `setup` object.

#### Scenario: Longer timeout

- **WHEN** `setup.timeoutMs` is 300000 and `bun install` takes 200 s
- **THEN** the command completes and the setup has no error

#### Scenario: A failed command runs again

- **WHEN** `setup.retries` is 1 and a `postCreate` command fails once, then succeeds
- **THEN** the setup has no error, and the step shows the second attempt

#### Scenario: Invalid value falls back

- **WHEN** `setup.concurrency` is 0
- **THEN** the queue uses 2

### Requirement: Required setup

A thread created with `requireSetup` SHALL NOT start its agent when a `postCreate` command of its new worktree still fails after its retries. The thread SHALL end as failed, and the reason recorded for it SHALL name the failing command and its error, so the issue factory reports "Worktree setup failed: …" on the run. A thread created without `requireSetup` SHALL keep starting its agent after a failed setup, as before.

#### Scenario: Factory implement thread with a failed install

- **WHEN** the factory's implementing worktree thread's `bun install` times out on every attempt
- **THEN** the thread fails without its agent starting, and the run fails with a reason that names `bun install` and the timeout

#### Scenario: Ordinary thread keeps best effort

- **WHEN** a member's worktree thread (no `requireSetup`) has a failed `postCreate` command
- **THEN** its agent starts in the worktree and the setup's activity is marked failed

### Requirement: The factory requires setup for implementing threads

The issue factory SHALL create the worktree threads in which a run implements (the run's branch, not a read-only step on its own thread) with `requireSetup`.

#### Scenario: Implement step

- **WHEN** a factory run's implement step starts a worktree thread on the run's branch
- **THEN** the thread is created with `requireSetup`

#### Scenario: Read-only role thread

- **WHEN** a read-only step (triage, review) starts its own thread
- **THEN** the thread is not created with `requireSetup`

### Requirement: A deleted thread leaves the queue

A setup whose thread was deleted while it waited SHALL NOT run its `postCreate` commands once its turn comes; it SHALL give its place to the next setup.

#### Scenario: Thread deleted while waiting

- **WHEN** a thread waiting for setup is deleted and then its turn comes
- **THEN** its commands do not run and the next waiting setup starts
