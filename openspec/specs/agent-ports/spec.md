# agent-ports Specification

## Purpose

Which port variables a command started by funny receives, and where they come from.

## Requirements

### Requirement: funny's own ports are not inherited

A process that funny starts for a project SHALL NOT receive the variables that say where funny's own server, runner or client listens, unless funny sets one for that process on purpose. This applies to agents, their commands and checks, terminals, setup commands and git hooks.

#### Scenario: A development server that reads PORT

- **WHEN** the runner's environment has `PORT=5002` and an agent starts a server that uses `PORT` or else 4173
- **THEN** the server listens on 4173

#### Scenario: A project secret named PORT

- **WHEN** the project has a secret `PORT` and the runner's environment has another value
- **THEN** the agent receives the project's value

### Requirement: A worktree's ports are in its environment

When a worktree was given ports from `portGroups`, the agent, commands, checks and terminals that run in it SHALL receive each port under every variable name its group declares. A project secret or an agent profile that sets the same name SHALL win.

#### Scenario: Two worktrees of one project

- **WHEN** `portGroups` declares a group with base port 4173 and variable `PORT`, and two worktrees exist
- **THEN** the agents of the two worktrees receive different values of `PORT`

#### Scenario: No envFiles

- **WHEN** `.funny.json` has `portGroups` and no `envFiles`
- **THEN** the worktree gets its ports, and no `.env` file is written

#### Scenario: Restart

- **WHEN** the runner restarts and the thread continues
- **THEN** its agent receives the same ports

#### Scenario: A thread in the project's checkout

- **WHEN** a thread runs in `local` mode
- **THEN** it receives no port variable from funny

### Requirement: The agent knows its ports

The system prompt of an agent whose worktree has ports SHALL name each group, its port and its variables. An agent with no ports SHALL get no such text.

#### Scenario: Ports named

- **WHEN** an agent starts in a worktree with a group `web` on port 4174
- **THEN** its system prompt says that `web` is on port 4174, in `PORT`
