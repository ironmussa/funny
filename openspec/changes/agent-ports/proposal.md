# Proposal

## Why

An agent inherits the ports of the funny it runs on. funny's `.env` sets `PORT`, `HOST`, `VITE_PORT`, `VITE_SERVER_PORT` and others, the runner loads them, and they pass to every command it starts. Most development servers read `PORT`. On 2026-12-26 a game whose Vite uses `process.env.PORT || 4173` with `strictPort` tried funny's own port and failed with `Port 5002 is already in use`, and Storybook has opened on funny's ports in several threads.

funny can already give each worktree its own ports (`portGroups` in `.funny.json`), but it only writes them to `.env` files. A server that reads its environment never sees them, and a project with `portGroups` and no `envFiles` gets nothing. In the same session each thread made up a port (5193, 4319, 4191, 4192).

## What Changes

- **Not inherited.** A command funny starts for a project no longer receives the variables that say where funny itself listens. This covers agents, their commands and checks, terminals, setup commands and git hooks.
- **Delivered.** The ports a worktree was given are also in the environment of its agent, commands, checks and terminals, under the names `portGroups` declares.
- **`envFiles` is optional for ports.** A project with `portGroups` alone gets its ports.
- **The agent is told.** Its system prompt names the worktree's ports, so it does not make one up.

## Capabilities

### New Capabilities

- `agent-ports`: which port variables a command started by funny receives, and where they come from.

### Modified Capabilities

None. How `worktree-setup` allocates ports and writes `.env` files does not change.

## Impact

- `packages/shared`: `lib/child-env.ts`.
- `packages/core`: `ports/` (keeps the allocation of a worktree).
- `packages/runtime`: `agent-startup/` (launch plan, system prefix), command and check launch, terminals.
- No database change, no server change, no client change.
- Outside this repository: a project that wants ports per worktree needs `portGroups` in its `.funny.json`. The game above has no such file.
