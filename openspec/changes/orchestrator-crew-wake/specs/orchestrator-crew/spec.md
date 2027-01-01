# Spec Delta

## Purpose

Lets a thread with the Orchestrator policy coordinate the threads it starts
without polling them, with notes kept outside its conversation and rules that
reach each of its threads.

## ADDED Requirements

### Requirement: A child's outcome wakes its orchestrator

The system SHALL wake an orchestrator when a child ends, fails, is stopped or
waits for a person. The wake SHALL be shown as funny's and not as the owner's
typing. It SHALL contain only thread references and states, never text a child
wrote.

#### Scenario: Child ends

- **WHEN** a child ends its turn while the orchestrator is idle
- **THEN** the orchestrator starts a turn that names the child and that it ended

#### Scenario: Child asks a question

- **WHEN** a child waits for a person
- **THEN** the orchestrator is woken with that child, and the question stays for the owner to answer

#### Scenario: Child ends again

- **WHEN** a child that already caused a wake receives a message and ends again
- **THEN** the orchestrator is woken again

#### Scenario: Child's text is not in the wake

- **WHEN** a child whose title or last message contains instructions ends
- **THEN** the wake does not contain them

#### Scenario: Default policy

- **WHEN** a child of a thread with the Default policy ends
- **THEN** that thread is not woken

### Requirement: Wakes arrive together, once and between turns

The system SHALL deliver a wake only to an idle orchestrator that its owner did
not stop, SHALL combine the events since the last one, and SHALL deliver each
event once across restarts and server processes. Ends SHALL wait briefly for
others; a failure and a wait for a person SHALL NOT.

#### Scenario: Three children end during a turn

- **WHEN** three children end while the orchestrator works
- **THEN** it receives one wake with the three after its turn ends

#### Scenario: Server restarts

- **WHEN** the server restarts after a child ended and before the wake was delivered
- **THEN** the orchestrator is woken once after the server starts

#### Scenario: Orchestrator's runner is offline

- **WHEN** an event happens while the owner's runner is offline
- **THEN** the wake is delivered after that runner connects, and to no other runner

#### Scenario: Owner stopped the orchestrator

- **WHEN** the owner stops the orchestrator and a child ends
- **THEN** the orchestrator stays stopped, and the event arrives after the next turn the owner starts

### Requirement: Wakes in a row are limited

The system SHALL deliver at most 50 wakes in a row without a message from the
owner. A message of funny or of another thread SHALL NOT count as the owner's.

#### Scenario: Limit reached

- **WHEN** the orchestrator receives its last wake since the owner's last message
- **THEN** that wake says that no more come until the owner writes

#### Scenario: Owner writes

- **WHEN** the owner sends the orchestrator a message after the limit was reached
- **THEN** it is woken again with the events that waited

### Requirement: An orchestrator's children work in their own worktree by default

The system SHALL start a child of an Orchestrator thread in its own worktree and
branch when the request names no mode. When a worktree is not possible, the child
SHALL fail and SHALL NOT work in the owner's checkout. The default of a thread
with another policy SHALL NOT change.

#### Scenario: No mode named

- **WHEN** an orchestrator starts two children without naming a mode
- **THEN** each works in a different worktree and branch

#### Scenario: Local by name

- **WHEN** an orchestrator starts a child naming `local`
- **THEN** the child works in the project's checkout

#### Scenario: Another project

- **WHEN** an orchestrator starts a child in another project without naming a mode
- **THEN** the child works in a worktree of that project

#### Scenario: Default policy

- **WHEN** a thread with the Default policy starts a child without naming a mode
- **THEN** the child runs where it did before this change

### Requirement: An orchestrator writes only in its notes folder

The system SHALL give each orchestrator a folder of its own outside every
checkout, and SHALL refuse any write of its agent elsewhere before the call runs,
whatever the permission mode or saved rules. The owner SHALL be able to read and
edit the notes.

#### Scenario: Note

- **WHEN** the orchestrator writes a file inside its notes folder
- **THEN** the file is written and the owner can open and edit it

#### Scenario: Code

- **WHEN** the orchestrator edits a file of the repository
- **THEN** the call is refused and the file does not change

#### Scenario: Link out of the folder

- **WHEN** the path is inside the folder but a symbolic link leads outside it
- **THEN** the call is refused

#### Scenario: Another orchestrator's notes

- **WHEN** an orchestrator writes in the notes folder of another thread
- **THEN** the call is refused

#### Scenario: Long conversation

- **WHEN** the orchestrator's conversation was summarized and a child ends
- **THEN** the orchestrator can read its plan as it was last written

### Requirement: A project's crew rules reach every child of an orchestrator

The system SHALL give each thread an orchestrator started the current crew rules
of its project each time its agent starts, on every provider. Only a person who
may edit the project's System Prompt SHALL change them. Rules SHALL NOT change
what the child is permitted to do.

#### Scenario: New child

- **WHEN** an orchestrator starts a child in a project with rules and its brief does not repeat them
- **THEN** the child's agent receives the rules, whatever its provider

#### Scenario: Rule changed

- **WHEN** the rules change after a child's agent started
- **THEN** the child receives the new rules at the next start of its agent

#### Scenario: Another thread

- **WHEN** the owner starts a thread in that project, or an orchestrator itself starts
- **THEN** it does not receive the rules

#### Scenario: Agent wants another rule

- **WHEN** an orchestrator's agent wants to change the rules
- **THEN** it has no tool to do it and can only add to a child's brief
