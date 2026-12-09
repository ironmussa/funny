# Spec Delta

## ADDED Requirements

### Requirement: funny_run_command is offered to every provider

The `funny` MCP server SHALL list `funny_run_command` for every agent spawn, whatever its provider, and its instructions SHALL tell the agent to run a command that may take minutes with `funny_run_command` instead of the provider's own background execution. `funny_run_command` SHALL accept `checkInMinutes`, `quietMinutes` and `wakeOnOutput`, and SHALL refuse a `wakeOnOutput` that is not a valid regular expression without launching anything.

#### Scenario: Claude is listed the tool

- **WHEN** an agent is spawned with the Claude provider
- **THEN** `funny_run_command` and `funny_stop_command` are in its tool list

#### Scenario: An invalid expression launches nothing

- **WHEN** the agent calls `funny_run_command` with `wakeOnOutput: "("`
- **THEN** the call fails saying the expression is not valid
- **AND** no job is started

### Requirement: An agent stops a job of its own thread

The system SHALL expose a `funny_stop_command` tool that cancels a running job started from the calling thread, by job id, and answers whether it was stopped or how it had already ended. It SHALL refuse a job of another thread, including another thread of the same user. Cancelling a job SHALL end its processes on every platform: on Windows, the job's process tree.

#### Scenario: Stop a job the thread started

- **WHEN** the agent calls `funny_stop_command` with the id of a running job of its thread
- **THEN** the job's processes are ended and the job is `cancelled`

#### Scenario: A job of another thread

- **WHEN** the agent calls `funny_stop_command` with the id of a job another thread started
- **THEN** the call fails and the job keeps running

#### Scenario: Cancel on Windows

- **WHEN** a job is cancelled on a Windows runner
- **THEN** its shell and the processes it started are no longer running
