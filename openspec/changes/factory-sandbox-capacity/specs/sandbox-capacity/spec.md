# Spec Delta

## Purpose

Lets work in sandboxes grow to what the owner's provider plan allows, and wait
instead of failing when the plan is full.

## ADDED Requirements

### Requirement: The owner sets the maximum

The system SHALL keep the maximum of runs in flight of each factory and SHALL let
the owner set a maximum of machines per sandbox connection. Work SHALL start only
within both. A factory in sandboxes SHALL accept a maximum above 20. A factory on
a computer SHALL run at most 20 at once.

#### Scenario: Maximum of 200

- **WHEN** the owner sets 200 runs and 200 machines, and 300 issues are ready
- **THEN** the factory grows until one of the two is reached, and the other issues wait

#### Scenario: Two machines per run

- **WHEN** the runs of a factory use all the machines of the connection before reaching its maximum of runs
- **THEN** no new run starts until there is room

#### Scenario: Factory moved to a computer

- **WHEN** a factory with a maximum of 200 stops using sandboxes
- **THEN** it runs at most 20 at once and the settings say so

### Requirement: A full plan makes work wait

The system SHALL keep a thread waiting when no machine can run now, and SHALL
start it when there is room. It SHALL NOT fail a thread or a run for that reason.
A waiting thread SHALL survive a server restart. An account problem that needs its
owner SHALL still fail with what to do.

#### Scenario: Provider refuses for lack of room

- **WHEN** the provider refuses a machine because the plan is full
- **THEN** the thread goes back to waiting and starts when a machine stops

#### Scenario: Message to a stopped sandbox

- **WHEN** a person messages a stopped sandbox while the plan is full
- **THEN** the message is kept and delivered when the machine wakes

#### Scenario: Billing problem

- **WHEN** the provider refuses because of billing
- **THEN** the thread fails with the reason and does not wait

### Requirement: Capacity is shared per connection

The system SHALL count machines per sandbox connection across all factories,
crews and threads that use it. Two server processes SHALL NOT give the same place
twice. One user's connection SHALL NOT be used or counted for another's work.

#### Scenario: Two factories

- **WHEN** two factories of the same owner use one connection
- **THEN** their machines together stay within the connection's maximum

### Requirement: Work in progress goes first

The system SHALL give a free place first to a person's message, then to runs in
progress, then to a crew's children, then to new runs. While work waits, it SHALL
stop machines whose agent is not working, after copying their work, and SHALL
never stop one whose agent is working.

#### Scenario: Review and new issue

- **WHEN** one place frees while a run's review and a new issue wait
- **THEN** the review gets it

#### Scenario: Idle implementer

- **WHEN** a run's implementer is idle and its reviewer waits for a place
- **THEN** the implementer's machine is copied and stopped, and the reviewer starts

### Requirement: Starts follow the provider's pace

The system SHALL pace creates and wakes together per connection, SHALL honor the
wait the provider asks for, and SHALL show the reason and time when an hourly or
daily limit holds them.

#### Scenario: Many at once

- **WHEN** 200 threads need a machine in the same minute on a plan of 50 starts per minute
- **THEN** they start over several minutes and none fails

### Requirement: The owner sees what limits the work

The system SHALL show for each connection the machines in use, its maximum,
whether the provider refused below it, the waiting threads, and what holds them.

#### Scenario: Waiting run

- **WHEN** a run waits for a machine
- **THEN** its card says so and does not show it as failed or working
