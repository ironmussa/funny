# Design

## Context

Every child process gets its environment through `buildChildEnv` / `scrubSensitiveEnv` (`packages/shared/src/lib/child-env.ts`), which drops funny's secrets, `FUNNY_DATA_DIR` and a production `NODE_ENV`. Port variables pass.

`allocatePorts` picks free ports per worktree and `copyAndOverrideEnv` writes them under a marker in each of `envFiles`. `writeEnvFiles` returns early when `envFiles` is empty. Nothing else records the allocation.

The agent's environment is made of layers in `planEnv` (`agent-startup/launch-plan.ts`): project secrets, funny, agent profile, factory git, read-only.

## Goals / Non-Goals

**Goals:** a project's server never tries funny's port by accident; threads in different worktrees get different ports with no choice by the agent.

**Non-Goals:** reserving ports machine-wide, stopping a process that holds a port, ports for sandbox threads (each has its own machine), reading a project's scripts to guess its ports.

## Decisions

### 1. Drop funny's port variables in `isFunnyOwnEnv`

The names join the ones funny keeps to itself: `PORT`, `HOST`, `CLIENT_PORT`, `VITE_PORT`, `VITE_SERVER_PORT`, `RUNNER_PORT`, `RUNNER_HOST`, `RUNNER_GRPC_PORT`, `RUNNER_GRPC_HOST`, `RUNNER_GRPC_ENDPOINT`, `CORS_ORIGIN`. One list, already used by every spawn. `extra` is not scrubbed, so what funny delivers on purpose stays.

_Alternative:_ drop everything the runner read from its `.env`. Rejected: Bun loads the file before any code runs, so the runner cannot tell those from the user's own environment.

_Consequence:_ a `PORT` the user exports in the shell that starts funny does not reach agents either. The two cannot be told apart, and a project's own `PORT` belongs in its `.env`, `portGroups` or project secrets.

**Checked:** no funny process started with a scrubbed environment reads one of these names. The PTY daemon and the PTY helper read none, and the desktop app and `dev:instance` set the ports of the processes they start.

### 2. Keep the allocation in the worktree's git directory

The port step also writes `funny-ports.json` in the worktree's git directory (`git rev-parse --git-dir`): group name, port and variable names. It is not in the checkout, so it cannot be committed or come from a branch, and git removes it with the worktree.

_Alternatives:_ read the `.env` files back, which fails with no `envFiles` and trusts files a branch can bring; a database column, which needs a migration and a server round trip for a fact that belongs to one machine.

A worktree from before this change has no file. It gets no port variables, as today, and keeps its `.env`.

### 3. Deliver them as the lowest layer funny adds

A new `worktree-ports` layer goes below `project-secrets`: a project secret or an agent profile that sets `PORT` was chosen by a person. Commands, checks and terminals add the same variables from the same file, through one function.

### 4. A thread in the project's own checkout gets no ports

Threads in `local` mode share one directory and its `.env`. They only stop inheriting funny's ports, so the project's own defaults apply. Two of them can still want one port, as two terminals of a person can.

### 5. A project with no `portGroups` gets no `PORT`

A made-up `PORT` would break projects that start two servers which both read it.

## Risks / Trade-offs

- [Someone relies on the inherited `PORT`] → They get the project's default instead of a clash. Said in the changelog of the pull request.
- [`strictPort` and no `portGroups`: two worktrees still clash on the default] → The failure then names the project's own port, and `portGroups` solves it.
- [The `pi` provider runs its shell in the runner's process, with the runner's whole environment] → Fixed after this change (issue #845): funny registers pi's shell tools with an environment made by `buildChildEnv` (`packages/core/src/agents/pi-shell.ts`), so its commands get the worktree's ports and neither funny's ports nor its secrets. Code of an extension the user adds to pi still runs in the runner's process.
- [A PTY daemon started before this change keeps the old `PORT` in its environment] → New terminals of a worktree with ports get theirs; others see the old value until the daemon restarts.
- [A process outside funny takes a port after it was allocated] → Same as today; the server says so.

## Migration Plan

Only the runner changes: restart it. Going back is a revert; an extra file in a git directory is ignored.
