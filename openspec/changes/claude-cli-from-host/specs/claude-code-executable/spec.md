# Spec Delta

## Purpose

Defines which Claude Code executable a runner uses, how its version limits what the runner offers, and what a runner does when no usable executable is found.

## ADDED Requirements

### Requirement: A runner uses one Claude Code executable

A runner SHALL use the same Claude Code executable for agent runs, helper generations, sign-in and sign-in status, and MCP server management. The executable SHALL be the first of these that exists: the path in `CLAUDE_BINARY_PATH`; the `claude` placed beside a standalone funny executable; the user's own install (on `PATH`, then the common install locations); funny's own install in its data directory. The copy packaged with the Claude Agent SDK SHALL NOT be used.

#### Scenario: The user's own install is used

- **WHEN** a runner starts on a host where `claude` is on `PATH` and `CLAUDE_BINARY_PATH` is not set
- **THEN** agent runs, sign-in status and MCP management all run that executable

#### Scenario: Only funny's own install exists

- **WHEN** a runner starts on a host with no `claude` of the user's and funny's own install is present
- **THEN** the runner uses funny's own install

#### Scenario: An explicit path wins

- **WHEN** `CLAUDE_BINARY_PATH` names an existing executable and another `claude` is on `PATH`
- **THEN** the runner uses the executable `CLAUDE_BINARY_PATH` names

#### Scenario: An explicit path that does not exist

- **WHEN** `CLAUDE_BINARY_PATH` names a file that does not exist
- **THEN** the runner reports Claude Code as missing with that path in the message, and does not use another executable

### Requirement: An install too old for read-only threads gives way to one that is not

When `CLAUDE_BINARY_PATH` is not set and the first executable found is older than the minimum version funny supports, the runner SHALL use the next one in the order that meets the minimum. When none meets it, the runner SHALL use the first one found.

#### Scenario: The user's install is too old and funny's is not

- **WHEN** the user's own `claude` is older than the supported minimum and funny's own install meets it
- **THEN** the runner uses funny's own install and the provider status says why

#### Scenario: No install meets the minimum

- **WHEN** every executable found is older than the supported minimum
- **THEN** the runner uses the first one found and the provider status shows the warning for an old version

### Requirement: Installing funny does not download the SDK's copy of Claude Code

Installing or running the published funny package SHALL NOT download the platform packages of the Claude Agent SDK. An install of the repository's workspace (development, a server runner's build, a sandbox runner) SHALL NOT keep them either.

#### Scenario: Running the published package

- **WHEN** a user runs the published package on a host that has Claude Code
- **THEN** no `@anthropic-ai/claude-agent-sdk-<platform>` package is installed and a Claude agent starts

#### Scenario: Installing the workspace

- **WHEN** the repository's dependencies are installed from its lockfile
- **THEN** no file named `claude` or `claude.exe` from an `@anthropic-ai/claude-agent-sdk-<platform>` package is on disk

### Requirement: A missing executable is reported, never replaced

When no Claude Code executable is found, the runner SHALL report the Claude provider as unavailable with the reason and, where funny can install it, the install action. A start of a Claude agent SHALL fail with an error shown in the thread. The runner SHALL NOT start the thread on another provider.

#### Scenario: Provider status without Claude Code

- **WHEN** a runner with no Claude Code executable reports its providers
- **THEN** Claude is listed as unavailable, with a message that Claude Code was not found and the action to install it

#### Scenario: Starting a thread without Claude Code

- **WHEN** a thread whose provider is Claude starts on a runner with no Claude Code executable
- **THEN** the thread shows an error naming the missing executable and no agent runs

#### Scenario: After the install

- **WHEN** the user installs Claude Code from the provider screen and the install finishes
- **THEN** the runner reports Claude as available without a restart

### Requirement: The provider status shows which executable runs

The runner SHALL report, for Claude, the executable's path, its version and where it came from (explicit path, beside the executable, the user's install, funny's install). A change of the executable on disk SHALL be reflected the next time the status is read.

#### Scenario: Reading the status

- **WHEN** a member opens the provider status of a runner that uses the user's own Claude Code
- **THEN** they see its path, its version and that it is the user's own install

#### Scenario: Claude Code updates itself

- **WHEN** Claude Code is replaced by a newer version while the runner is running
- **THEN** the next provider status and the next agent start use the new version

### Requirement: A model is offered only on a Claude Code that runs it

A Claude model MAY declare the oldest Claude Code version that runs it. A runner whose Claude Code is older SHALL NOT offer that model and SHALL say which version it needs. A start that names such a model SHALL fail with an error shown in the thread and SHALL NOT run on another model. A model that declares no minimum SHALL always be offered.

#### Scenario: A model the executable is too old for

- **WHEN** a runner's Claude Code is older than the minimum a model declares
- **THEN** that model is absent from the models the runner offers, and the provider status names the model and the version it needs

#### Scenario: A start that names it anyway

- **WHEN** an automation, a factory step or a saved default starts a thread with that model on that runner
- **THEN** the thread shows an error naming the model, the version it needs and the version found, and no agent runs

#### Scenario: A model with no minimum

- **WHEN** a model declares no minimum version
- **THEN** every runner with a Claude Code executable offers it

### Requirement: A read-only thread needs the supported minimum

A read-only thread SHALL NOT start on a Claude Code older than the minimum version funny supports, or on one whose version cannot be read. The thread SHALL show an error naming both versions. Any other thread SHALL start, and the provider status SHALL show a warning that the version is older than funny supports.

#### Scenario: Read-only thread on an old Claude Code

- **WHEN** a read-only thread starts on a runner whose Claude Code is older than the supported minimum
- **THEN** the thread shows an error with the version found and the minimum, and no agent runs

#### Scenario: Version cannot be read

- **WHEN** a read-only thread starts and the executable does not answer its version
- **THEN** the thread shows an error and no agent runs

#### Scenario: Ordinary thread on an old Claude Code

- **WHEN** a thread that is not read-only starts on that runner
- **THEN** the agent runs, and the provider status shows the warning

### Requirement: Server and sandbox runners run a pinned Claude Code

A runner built for a server deploy and a runner installed in a sandbox SHALL install the Claude Code version the repository pins and SHALL use that install. A server runner's build SHALL fail when that install fails. A sandbox whose install failed SHALL report Claude as unavailable under the missing-executable requirement.

#### Scenario: A server runner's deploy

- **WHEN** the server runner is built and started
- **THEN** its provider status shows the pinned version, from an explicit path

#### Scenario: The pinned install fails in a server build

- **WHEN** the pinned Claude Code cannot be installed during a server runner's build
- **THEN** the build fails

#### Scenario: A sandbox runner

- **WHEN** a sandbox runner is installed for a commit
- **THEN** a Claude thread in that sandbox runs on the version pinned at that commit
