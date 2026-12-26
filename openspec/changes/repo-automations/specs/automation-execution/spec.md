## MODIFIED Requirements

### Requirement: Runs are read-only threads

Each run that starts an agent SHALL create a new thread in the automation's project with source `automation`, local mode, and the automation's prompt, provider, model, and permission mode. The agent in that thread MUST NOT be able to use file-editing, file-writing, or notebook-editing tools, on any provider, nor shell tools outside a read-only sandbox. The thread of an automation with a check SHALL be a read-only thread: its shell writes nothing to the checkout and has no network. On a provider that applies no list of denied tools but has a read-only sandbox (Codex), the run's thread SHALL be a read-only thread: a command it runs writes nothing and has no network. A provider with neither SHALL be refused: saving an automation on it fails with the reason, and a run of one saved earlier fails to start with a reason the thread shows.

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
- **THEN** no thread is created, and the run is still in the automation's run history

#### Scenario: Run thread is visible to its owner

- **WHEN** a run starts
- **THEN** its thread appears in the owner's project with source `automation`, and the owner is notified that a run started

### Requirement: Runs are completed and summarized

When a run's thread reaches a terminal status (completed, failed, stopped, or interrupted), the system SHALL record the run's final status, its completion time, and a summary taken from the agent's last reply. A run that ends after its check SHALL be recorded with its final status, its completion time and a summary of the check. A completed run whose agent ran SHALL be marked as having findings and stay pending review in the owner's inbox. A completed run that started no agent SHALL be marked as having no findings and SHALL NOT wait in the inbox. A run that did not complete SHALL be marked failed and SHALL remain visible in the run history (it is not silently dismissed). The owner SHALL be notified when a run finishes. Completion SHALL NOT depend on polling or on the owner having a browser open.

#### Scenario: Run completes

- **WHEN** a run's thread reaches status completed
- **THEN** the run is marked completed with findings, a summary from the agent's last reply, and its completion time, and it is pending review in the inbox

#### Scenario: Run does not complete

- **WHEN** a run's thread ends with status failed, stopped, or interrupted
- **THEN** the run is marked failed with its completion time and remains visible in the automation's run history

#### Scenario: An interrupted run is continued

- **WHEN** a run failed because its runner stopped, and its owner's follow-up makes the thread complete
- **THEN** the run is completed from that reply as if it had not been interrupted, its issues included

#### Scenario: Owner is offline when the run finishes

- **WHEN** a run's thread finishes while the owner has no browser connected
- **THEN** the run is still recorded as finished and is visible the next time the owner opens the inbox

#### Scenario: Nothing new

- **WHEN** a run's check gives no new finding
- **THEN** the run is completed without findings, shows in the run history and does not appear as pending in the inbox
