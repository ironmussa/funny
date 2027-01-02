## ADDED Requirements

### Requirement: Automatic model of a thread

The system SHALL accept `funny-auto` as the model of a thread of any provider and of its follow-ups, and SHALL start each turn's agent on a real provider and model. A thread with any other model SHALL NOT be routed.

#### Scenario: Auto becomes a real model

- **WHEN** a turn of a thread set to the automatic model starts
- **THEN** the agent process is started with a provider and one of its models, never with `funny-auto`

#### Scenario: Fixed model

- **WHEN** a turn of a thread with a fixed model starts
- **THEN** the runner does not ask the server for a model

#### Scenario: Where it is refused

- **WHEN** `funny-auto` is given for an automation, a factory step or a level
- **THEN** the request is refused as an invalid model

### Requirement: The user sets the model of each level

Each user SHALL be able to set the provider and model of the light, the middle and the strong level. A level not set SHALL use its default, and the server SHALL read the levels of the thread's owner at each turn.

#### Scenario: A level of another provider

- **WHEN** the middle level is set to a Codex model and an ordinary turn starts on a runner with Codex
- **THEN** the turn runs on that Codex model

#### Scenario: A model of the wrong provider

- **WHEN** a level is saved with a model its provider does not have
- **THEN** the change is refused and the stored levels stay

### Requirement: A change of provider keeps the thread's limits and history

A turn SHALL run only on a provider that is installed on its runner and holds the agent to the thread's permission mode, denied tools, tool policy, and read-only or sandbox limits. When the provider changes, the thread's history SHALL be given to the new agent.

#### Scenario: A level that cannot run

- **WHEN** the provider of the chosen level cannot run the turn
- **THEN** the turn runs on the next level up that can, else the next one down, else the default model of a provider that can

#### Scenario: No provider holds the limits

- **WHEN** no installed provider can hold the agent to the thread's limits
- **THEN** the start fails with a message that says so, and no agent runs

#### Scenario: A provider's own command

- **WHEN** the message is a native command of the thread's provider
- **THEN** the turn stays on that provider
- **AND** the start fails when that provider cannot hold the limits and has a session of the thread

#### Scenario: Another provider than the last turn

- **WHEN** the chosen provider is not the one of the thread's last turn
- **THEN** the agent starts in a new session with the thread's history, and the thread shows the new provider

### Requirement: Each routed turn is recorded

The server SHALL store for each routed turn its level, provider, model, reason and difficulty, and when it ends its state, cost, tool calls, failed tool calls and last check result. It SHALL NOT store the prompt there.

#### Scenario: A turn ends

- **WHEN** a routed turn completes, fails, is stopped or is interrupted
- **THEN** its record has that state and what the turn cost

#### Scenario: A turn that was not seen to end

- **WHEN** another routed turn of the thread starts while one is still open
- **THEN** the open one is marked as replaced

### Requirement: A failure of the router never stops a start

When no choice arrives in time, a turn SHALL start on the default model of the thread's provider, or of another provider when the thread's cannot hold its limits.

#### Scenario: No answer

- **WHEN** the server does not answer within the runner's limit, refuses the operation, or answers a model or provider the runner cannot start
- **THEN** the turn starts on the default model of the thread's provider, or of one that holds the thread's limits

#### Scenario: Engine failure

- **WHEN** the engine is not installed, crashes or exceeds the server's limit
- **THEN** the server answers the thread's previous level, or the strongest one on a new thread

### Requirement: Choice by difficulty

The server SHALL choose among the light, the middle and the strong level from the message and the thread's recent tool calls, without sending either to another service.

#### Scenario: Small change

- **WHEN** a new thread asks for a small change that the classifier scores as easy
- **THEN** it runs on the light level

#### Scenario: Easy score without evidence of a small change

- **WHEN** a new thread's message scores as easy but does not describe a small change
- **THEN** it runs on the middle level

#### Scenario: Hard task

- **WHEN** the classifier scores the message above the cutoff
- **THEN** it runs on the strong level

#### Scenario: Hard problem with an easy score

- **WHEN** a message names a hard problem (a race condition, a memory leak, a failure nobody can explain, a change without downtime) and is not a small change
- **THEN** it runs on the strong level, whatever it scores

#### Scenario: Stuck thread

- **WHEN** the thread's recent tool calls keep failing
- **THEN** its next turn runs on the strong level, whatever the message scores

### Requirement: A thread never moves down

The server SHALL NOT choose a lower level than the one of the thread's previous turn.

#### Scenario: Small follow-up of hard work

- **WHEN** a thread that ran on the strong level gets a small request
- **THEN** it stays on the strong level

#### Scenario: Going on

- **WHEN** a message only tells the agent to go on
- **THEN** the thread keeps its level and the engine is not asked

#### Scenario: Same turn

- **WHEN** a start continues a turn (a steer, an approved tool call, the replay of a lost session)
- **THEN** it uses that turn's provider and model

### Requirement: The choice is visible

The chosen model SHALL be stored on the message that asked for it and shown there without a reload. The picker SHALL offer the automatic model only when the server has the router installed.

#### Scenario: Live label

- **WHEN** the server chooses a model for a message shown as Auto
- **THEN** open clients show the chosen model on it

#### Scenario: Router not installed

- **WHEN** the server has no router files
- **THEN** the picker does not offer Auto
