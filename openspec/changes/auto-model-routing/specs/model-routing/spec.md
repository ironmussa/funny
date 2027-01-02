## ADDED Requirements

### Requirement: Automatic model of a Claude thread

The system SHALL accept `auto` as the model of a Claude thread and of its follow-ups, and SHALL start each turn's agent on a real Claude model of the registry. A thread with any other model SHALL NOT be routed.

#### Scenario: Auto becomes a real model

- **WHEN** a turn of a thread set to `auto` starts
- **THEN** the agent process is started with a model of the registry, never with `auto`

#### Scenario: Fixed model

- **WHEN** a turn of a thread with a fixed model starts
- **THEN** the runner does not ask the server for a model

#### Scenario: Where it is refused

- **WHEN** `auto` is given for another provider, an automation or a factory step
- **THEN** the request is refused as an invalid model

### Requirement: Routing never stops a start

A turn SHALL start on the default model when no choice arrives in time.

#### Scenario: No answer

- **WHEN** the server does not answer within the runner's limit, refuses the operation, or answers an unknown model
- **THEN** the turn starts on the default model

#### Scenario: Engine failure

- **WHEN** the engine is not installed, crashes or exceeds the server's limit
- **THEN** the server answers the thread's previous model, or the default one on a new thread

### Requirement: Choice by difficulty

The server SHALL choose among a light, a middle and the default model from the message and the thread's recent tool calls, without sending either to another service.

#### Scenario: Small change

- **WHEN** a new thread asks for a small change that the classifier scores as easy
- **THEN** it runs on the light model

#### Scenario: Easy score without evidence of a small change

- **WHEN** a new thread's message scores as easy but does not describe a small change
- **THEN** it runs on the middle model

#### Scenario: Hard task

- **WHEN** the classifier scores the message above the cutoff
- **THEN** it runs on the default model

#### Scenario: Stuck thread

- **WHEN** the thread's recent tool calls keep failing
- **THEN** its next turn runs on the default model, whatever the message scores

### Requirement: A thread never moves down

The server SHALL NOT choose a lower level than the one of the thread's previous turn.

#### Scenario: Small follow-up of hard work

- **WHEN** a thread that ran on the default model gets a small request
- **THEN** it stays on the default model

#### Scenario: Going on

- **WHEN** a message only tells the agent to go on
- **THEN** the thread keeps its model and the engine is not asked

#### Scenario: Same turn

- **WHEN** a start continues a turn (a steer, an approved tool call, the replay of a lost session)
- **THEN** it uses that turn's model

### Requirement: The choice is visible

The chosen model SHALL be stored on the message that asked for it and shown there without a reload. The picker SHALL offer `auto` only when the server has the router installed.

#### Scenario: Live label

- **WHEN** the server chooses a model for a message shown as `auto`
- **THEN** open clients show the chosen model on it

#### Scenario: Router not installed

- **WHEN** the server has no router files
- **THEN** the picker does not offer `auto`
