# thread-command-hold Specification

## Purpose

Defines the stored status of a thread whose agent ended its turn while one of its commands is still running, how such a thread ends, and when its run is announced as finished.

## Requirements

### Requirement: A command holds its thread as running

The system SHALL keep a thread's stored status `running` when its agent's turn ends successfully while at least one command of that thread (a `funny_run_command` job that is not a service) is running. A service job MUST NOT hold a thread. A turn that ends waiting on the user or as failed MUST keep the status it has today.

#### Scenario: The turn ends while a command runs

- **WHEN** an agent starts a command, ends its turn successfully, and the command is still running
- **THEN** the thread's stored status is `running`
- **AND** the thread has no new `completedAt`

#### Scenario: Only a service runs

- **WHEN** an agent's turn ends successfully and the thread's only running job is a service
- **THEN** the thread's stored status is `completed`

#### Scenario: The turn ends waiting on the user

- **WHEN** an agent's turn ends with a question or a permission request while a command runs
- **THEN** the thread's stored status is `waiting`

### Requirement: The end of the run is not announced while a command holds the thread

The system SHALL NOT produce any effect of a finished run for a held turn: no "finished" toast, desktop notification or Web Push, no move of the thread's stage to `review`, no changed-files summary, and no completion signal to a pipeline or a factory step waiting on the thread. Each of these MUST happen once, when the thread reaches an ended status.

#### Scenario: No notification for a held turn

- **WHEN** an agent's turn ends while a command of the thread runs
- **THEN** the user receives no notification that the agent finished

#### Scenario: Effects at the real end

- **WHEN** the command ends, the agent is woken, and its next turn ends successfully with no command running
- **THEN** the thread's stored status is `completed`
- **AND** the stage move, the changed-files summary and the notifications happen once

#### Scenario: A factory step keeps waiting

- **WHEN** a factory agent step's thread is held by a command
- **THEN** the step is not reported as finished

### Requirement: A held thread stays running until its agent starts again

The system SHALL keep a held thread's stored status `running` from the moment its command ends until the woken agent's turn is running, with no ended status in between.

#### Scenario: The command ends

- **WHEN** the last command holding a thread ends and the agent is being started with its result
- **THEN** every read of the thread's status during that start is `running`

### Requirement: A held thread ends when nothing holds it and no turn follows

The system SHALL end a held thread when its last holding command stops holding it and no agent turn will follow, and SHALL then send the thread's queued follow-ups. The resulting status MUST be `stopped` when the user stopped the thread, and `completed` when the command was cancelled on its own, was released to a service, or its end could not start the agent.

#### Scenario: The user stops a held thread

- **WHEN** the user presses Stop on a thread held by a command
- **THEN** the command is cancelled
- **AND** the thread's stored status is `stopped`

#### Scenario: The command is cancelled from its card

- **WHEN** the user cancels the only command holding a thread and no agent turn is running
- **THEN** the thread's stored status is `completed`
- **AND** a queued follow-up is sent

#### Scenario: The command is released to a service

- **WHEN** the user chooses "Don't wait for this" on the only command holding a thread
- **THEN** the thread's stored status is `completed` and the command keeps running

#### Scenario: Another command still holds the thread

- **WHEN** one of two commands holding a thread is cancelled
- **THEN** the thread's stored status stays `running`

#### Scenario: The command stops holding as the turn ends

- **WHEN** the last holding command is cancelled at the same moment its agent's turn ends as held
- **THEN** the thread reaches an ended status and does not stay `running`

### Requirement: A held thread survives a runner restart

The system SHALL keep a held thread `running` across a restart of its runner while its command is recorded as running, and SHALL wake the agent with the command's outcome once the runner is back, including when the command's process was lost during the restart.

#### Scenario: The runner restarts while a command runs

- **WHEN** the runner restarts while a command holds a thread and the command's process survives
- **THEN** the thread's stored status stays `running`
- **AND** the agent is woken when the command ends

#### Scenario: The command's process was lost

- **WHEN** the runner comes back and the holding command's process no longer exists
- **THEN** the agent is woken with a result that says the command was killed

### Requirement: Old and new versions work together

The system SHALL behave no worse than before this change when only one side is updated: a client that is not updated MUST show a held thread as working when the runner is updated, and an updated client MUST show a thread as working when a runner that is not updated stores it as `completed` while its command runs.

#### Scenario: Updated client, old runner

- **WHEN** a runner that is not updated stores `completed` for a thread whose command still runs
- **THEN** the client shows the thread as working and announces no finished run
