## MODIFIED Requirements

### Requirement: Runs are read-only threads

Each run SHALL create a new thread in the automation's project with source `automation`, in the run's own workspace, and with the automation's prompt, provider, model, and permission mode. The agent in that thread MUST NOT be able to use file-editing, file-writing, or notebook-editing tools, on any provider, nor shell tools outside a read-only sandbox. The thread of an automation with a check SHALL be a read-only thread: its shell writes nothing to the checkout and has no network. On a provider that applies no list of denied tools but has a read-only sandbox (Codex), the run's thread SHALL be a read-only thread: a command it runs writes nothing and has no network. A provider with neither SHALL be refused: saving an automation on it fails with the reason, and a run of one saved earlier fails to start with a reason the thread shows.

#### Scenario: Run thread is restricted

- **WHEN** the agent of a run without a check attempts to edit or write a file or run a shell command
- **THEN** the tool is unavailable to the agent

#### Scenario: Run thread after a check

- **WHEN** the agent of a run with a check runs a shell command
- **THEN** the command runs in the read-only sandbox, and editing or writing a file is unavailable

#### Scenario: Run cannot delegate

- **WHEN** an automation's agent runs, at its start or on a later wake
- **THEN** it is not offered the tool that starts another thread, whose agent would have the denied tools

#### Scenario: Run on Codex

- **WHEN** an automation on Codex runs
- **THEN** its thread is read-only and the agent runs in Codex's read-only permission profile

#### Scenario: Provider that cannot be held

- **WHEN** a run starts on a provider that applies neither a list of denied tools nor a read-only sandbox
- **THEN** no agent starts, and the run fails with the reason

#### Scenario: Run that starts no agent

- **WHEN** a run ends after its check, without starting an agent
- **THEN** its thread is deleted, and the run is still in the automation's run history

#### Scenario: Run thread is visible to its owner

- **WHEN** a run starts
- **THEN** its thread appears in the owner's project with source `automation`, and the owner is notified that a run started
