# Proposal

## Why

`funny_run_checks` picks a command only for the toolchains it knows (package.json, Python, Cargo, Go). In any other project the agent has to remember the command and pass it each time, a raw Bash call of it is not redirected, and the answer says that only the exit code was read even when the command printed test events that funny did read. Supporting each language with a change in funny does not scale.

## What Changes

- New optional `.funny.json` key `checks`: the command of each kind of check, as a string or as an object that says how it takes a scope and a filter. It wins over detection.
- Test runs have `FUNNY_TEST_EVENTS=1` in their environment, so a script knows its events are read.
- The "not a recognised check" note is given only when the command is not declared and its output told funny nothing.
- Claude's Bash redirect covers declared commands. Another check of a declared kind is redirected with its exact command, since the call without one now runs the declared command.
- The test event lines (`##funny-test`) are documented as a public contract.
- Saving the project settings form keeps the file's other keys as written, entries funny ignores included.

## Capabilities

### New Capabilities

- `declared-checks`: how a project declares its check commands, how they are chosen, run and redirected to, and the test events any command can report with.

### Modified Capabilities

## Impact

- `packages/shared`: `.funny.json` type, schema and published JSON Schema; `checks/declared.ts`; the output parser says whether it read events.
- `packages/core`: `check-redirect.ts`, `claude-tool-gate.ts`.
- `packages/runtime`: `services/checks/` (plan, environment, summary), `project-config-service.ts`.
- Docs: `docs/visualizer-plugins.md`, `openwiki/domain/threads-and-worktrees.md`.
- No database, protocol or server change. A runner needs a restart.
