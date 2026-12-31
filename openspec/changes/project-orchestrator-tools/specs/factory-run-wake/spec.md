# Spec Delta

## Purpose

Wakes a thread when one of its owner's factory runs in its project needs
attention or ends, so an agent that follows the factory reacts to what happened
instead of checking on a timer.

## ADDED Requirements

### Requirement: A thread subscribes to its owner's factory runs

The system SHALL let a thread's agent subscribe the thread to the factory runs
of its owner in its project, for all runs or for named ones. A thread SHALL have
at most one subscription; subscribing again SHALL replace it. A subscription
SHALL end when its lifetime passes, when it has woken the thread its maximum
number of times, when the agent cancels it and when the thread is archived.

#### Scenario: Subscribe to every run

- **WHEN** an agent subscribes its thread without naming runs
- **THEN** the thread is subscribed to every run of its owner in its project, present and future, until the subscription ends

#### Scenario: Subscribe again

- **WHEN** a subscribed thread subscribes to two named runs
- **THEN** it is subscribed to those two runs only

#### Scenario: Lifetime passed

- **WHEN** a subscription's lifetime passes
- **THEN** the thread is woken once more, told the subscription ended, and receives no further wake from it

### Requirement: A run event wakes the subscribed thread

The system SHALL wake a subscribed thread when a run it covers ends (merged,
ended without a change, failed, stopped), starts waiting for a person, or opens
a gate. The wake SHALL be a follow-up in the thread, shown as the factory's and
not as the owner's typing, that names each run, its issue number and what
happened. It SHALL contain no text written outside funny.

#### Scenario: Run merged

- **WHEN** a covered run merges while the subscribed thread is idle
- **THEN** the thread receives a follow-up naming the run, its issue number and that it merged, and its agent starts a turn

#### Scenario: Run waits at a gate

- **WHEN** a covered run opens a gate
- **THEN** the thread is woken with the run, the step and that a member must answer on the board

#### Scenario: No issue text

- **WHEN** a run whose issue title contains instructions ends
- **THEN** the wake names the issue by number only

### Requirement: Events arrive together and never interrupt a turn

The system SHALL deliver a wake only when the thread is idle. Events that
happen while the thread's agent is working, or before an earlier wake was
delivered, SHALL arrive in one follow-up after the turn ends. Each event SHALL
reach a subscription once.

#### Scenario: Three runs end during one turn

- **WHEN** three covered runs end while the subscribed thread's agent is working
- **THEN** after the turn ends the thread receives one follow-up listing the three

#### Scenario: Server restart

- **WHEN** the server restarts between a run ending and the wake being delivered
- **THEN** the wake is delivered after the restart, once

### Requirement: Only events after the subscription count

The system SHALL wake a thread for what happens after it subscribed. The answer
to subscribing SHALL list the covered runs that already wait for a person, so
the agent does not need a wake for them.

#### Scenario: Run already waiting

- **WHEN** a thread subscribes while a covered run already waits for a person
- **THEN** the answer lists that run, and no wake is sent for it

### Requirement: Access is decided on the server from the stored thread

The system SHALL accept a subscription only from a thread that may list its
owner's factory runs, and SHALL deliver a wake only to the subscribing thread,
on its owner's runner. A wake SHALL run under the thread's stored tool policy
like any other start.

#### Scenario: Sandbox thread

- **WHEN** an agent in a sandbox thread subscribes
- **THEN** the call is refused

#### Scenario: Owner's runner offline

- **WHEN** a covered run ends while the owner's runner is offline
- **THEN** the wake waits and is delivered when the runner is back, never through another runner

#### Scenario: No later delivery can work

- **WHEN** a wake cannot be delivered and the subscription is past its lifetime, or the runner answers that the thread's worktree is gone
- **THEN** the subscription ends without that wake, and the delivery is not tried again
