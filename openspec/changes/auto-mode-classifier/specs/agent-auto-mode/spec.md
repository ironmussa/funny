# Agent auto mode

## ADDED Requirements

### Requirement: In auto mode Claude's classifier decides what the user did not

In a thread in `auto` mode, the system SHALL leave every tool call to Claude Code's auto mode classifier, except a call refused by the thread's tool policy, its denied tools or a saved rule, and a call allowed by a saved rule or an approval. The system SHALL NOT pre-approve any tool or MCP server in that mode, its own server included.

#### Scenario: A call nobody decided

- **WHEN** an agent in auto mode calls `Bash` and no saved rule matches
- **THEN** the classifier decides the call, and a call it blocks does not run

#### Scenario: A tool of an MCP server

- **WHEN** an agent in auto mode calls a tool of a configured MCP server
- **THEN** the classifier decides the call

#### Scenario: funny's command tool

- **WHEN** an agent in auto mode calls `funny_run_command`
- **THEN** the classifier decides the call, as for `Bash`

#### Scenario: A saved rule

- **WHEN** the user saved "always allow" for a command and an agent in auto mode runs it
- **THEN** it runs without the classifier

### Requirement: A call the classifier hands to a person is answered on the live process

When Claude Code asks a person about a call in auto mode, the system SHALL show an approval card for that call and SHALL give the answer to the running process. An approval SHALL allow that call only.

#### Scenario: Several blocks in a row

- **WHEN** the classifier blocked several calls in a row and Claude Code asks about the next one
- **THEN** the thread waits with an approval card, and approving it runs that call without restarting the agent

#### Scenario: The user says no

- **WHEN** the user denies the card
- **THEN** the call does not run and the agent goes on
