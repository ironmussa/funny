# Spec Delta

## Purpose

Lets a project in any language tell funny which command runs each kind of check, and lets any test command report its results live, without support for its tools in funny.

## ADDED Requirements

### Requirement: Declared commands

`.funny.json` MAY have a `checks` object whose keys are kinds of check (`test`, `typecheck`, `lint`, `format`, `build`, `verify`) and whose values are a command, or an object with `command` and optional `scope` and `filter` templates. For a call without `command`, `funny_run_checks` SHALL run the command declared for the kind in the `.funny.json` of the directory the check runs in, before any detection. `verify` without a declaration SHALL use the declared command of each of its parts.

#### Scenario: Project without a known manifest

- **WHEN** `.funny.json` has `"checks": { "test": "sh run-tests.sh" }`, the project has no manifest funny knows and the agent calls the tool with `kind: "test"`
- **THEN** `sh run-tests.sh` runs, and the answer has no note about an unrecognised command

#### Scenario: Declaration and detection

- **WHEN** a project declares `test` and also has a `test` script in package.json
- **THEN** the declared command runs

#### Scenario: Exact command

- **WHEN** the call has a `command`
- **THEN** that command runs, whatever is declared

### Requirement: Scope and filter of a declared command

A command declared as a string SHALL run unchanged when the call has a scope or a filter, and the answer SHALL say what was ignored. A command declared as an object SHALL get its `filter` and then its `scope` template added when the call has them, with `{}` replaced by the shell-quoted value.

#### Scenario: String

- **WHEN** `test` is `"make check"` and the call has `scope: ["a"]`
- **THEN** `make check` runs and the answer notes that the scope was ignored

#### Scenario: Object

- **WHEN** `test` is `{ "command": "zig build test", "scope": "-- {}", "filter": "--filter {}" }` and the call has `scope: ["a"]` and `filter: "x y"`
- **THEN** `zig build test --filter 'x y' -- a` runs

### Requirement: A declared command outside the checks queue

A command declared as an object with `queue: false` SHALL run without taking or waiting for a place in the project's `checks` queue, in the foreground and in the background. It is for a command that runs on another machine or limits itself. A call whose exact `command` is the declared one SHALL do the same. Any other value of `queue`, and any other exact `command`, SHALL keep the queue.

#### Scenario: Full queue

- **WHEN** `test` is `{ "command": "sh remote.sh", "queue": false }` and every place of the `checks` queue is taken
- **THEN** `sh remote.sh` starts at once

### Requirement: Project secrets of a declared command

A command declared as an object MAY name project secrets in `secrets`. Its run, in the foreground and in the background, SHALL get those of them that the thread's agent receives, as environment variables, and no other project secret. A `verify` made of the declared parts SHALL give each part only the ones that part names. The run SHALL go on without a secret that is missing or cannot be read, and the answer SHALL say so. A value SHALL NOT be written to disk by funny, and SHALL be taken out of the output funny shows.

#### Scenario: Named secret

- **WHEN** `test` has `"secrets": ["CLOUD_KEY"]` and the project has the secrets `CLOUD_KEY` and `OTHER`
- **THEN** the command sees `CLOUD_KEY` and does not see `OTHER`

#### Scenario: Missing secret

- **WHEN** the project has no `CLOUD_KEY`
- **THEN** the command runs without it and the answer names it

### Requirement: Mistakes in the declaration are visible

An entry funny cannot use SHALL be ignored without discarding the rest of the file, and named in the answer of the check. Saving the project settings SHALL keep `checks` as written.

#### Scenario: Unknown kind

- **WHEN** `checks` has the key `tests`
- **THEN** detection is used and the answer says `checks.tests` is not a kind of check

### Requirement: Test events

For a run of kind `test`, funny SHALL set `FUNNY_TEST_EVENTS=1` in the environment of its command and SHALL read the event lines (`##funny-test ` followed by a JSON object) that any command prints: `events-only`, `run`, `file`, `test` and `file-end`. Runs of other kinds SHALL NOT have the variable set by funny. The events SHALL be documented as a public contract.

#### Scenario: Shell script

- **WHEN** a script prints a `run`, a passed `test` and a failed `test` with an error line
- **THEN** the widget and the answer show 1 passed, 1 failed and the failure as `file:line name — message`

#### Scenario: Undeclared command that reports

- **WHEN** the call has a `command` funny does not know and its output has test events
- **THEN** the answer does not say that only its exit code was read

### Requirement: Redirect of declared commands

With the project's redirect setting on, a Claude agent's Bash call that is a declared command, with or without environment assignments before it, SHALL be denied with the equivalent `funny_run_checks` call. The declared command with other arguments, or as part of a larger script, SHALL run unchanged. A known check of a declared kind that is not the declared command SHALL be redirected with its exact command.

#### Scenario: With variables

- **WHEN** `test` is `"sh t.sh"` and the agent runs `JOBS=2 sh t.sh`
- **THEN** the call is denied and the reason names `{"kind":"test","command":"JOBS=2 sh t.sh"}`

#### Scenario: Setting off

- **WHEN** the project's redirect setting is off
- **THEN** the command runs unchanged
