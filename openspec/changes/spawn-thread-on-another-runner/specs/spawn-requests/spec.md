## ADDED Requirements

### Requirement: A thread on another runner starts only when the owner approves it

When an agent asks with `funny_spawn_thread` for a thread in a project its runner may not serve, the
system SHALL start nothing and SHALL show the thread's owner a card with the project, the runner and
the whole prompt. Only the thread's owner, in a browser session, SHALL be able to approve or decline.
A request the system would refuse for another reason SHALL be refused without asking the owner.

#### Scenario: Approved

- **WHEN** the owner approves the request
- **THEN** the thread starts once, with the prompt that was shown, on the runner that serves the project
- **AND** the asking agent is told the thread's id

#### Scenario: Declined or unanswered

- **WHEN** the owner declines, or a day passes without an answer
- **THEN** nothing starts and the asking agent is told

#### Scenario: Access lost meanwhile

- **WHEN** the owner approves after losing `steer` on the project
- **THEN** nothing starts and the owner is told why

#### Scenario: The runner is offline

- **WHEN** the owner approves while the project's runner is offline
- **THEN** nothing starts, no other runner is used, and the request stays open

#### Scenario: Someone the thread is shared with

- **WHEN** a sharee opens the thread
- **THEN** they see the request without a way to answer it
