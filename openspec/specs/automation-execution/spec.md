# automation-execution Specification

## Purpose

Defines when and where automation runs execute, how each run is recorded and completed, and the guarantees that keep runs inside the automation owner's own runner.

## Requirements

### Requirement: Enabled automations run on their schedule

The system SHALL execute each enabled automation at every occurrence of its cron schedule while the server is running. Disabled automations SHALL NOT run on a schedule. Creating, updating, enabling, disabling, or deleting an automation SHALL take effect for subsequent occurrences without a server restart. Occurrences missed while the server was down SHALL NOT be replayed.

#### Scenario: Scheduled run fires

- **WHEN** an enabled automation's schedule occurrence is reached
- **THEN** a new run is started for that automation and its `lastRunAt` is set to the start time

#### Scenario: Disabled automation does not fire

- **WHEN** an automation is disabled and its schedule occurrence is reached
- **THEN** no run is started

#### Scenario: Schedule change applies immediately

- **WHEN** a user changes an automation's schedule
- **THEN** subsequent runs follow the new schedule and `nextRunAt` reflects the next occurrence of the new schedule

#### Scenario: Deleted automation stops firing

- **WHEN** an automation is deleted
- **THEN** no further runs are started for it

#### Scenario: No catch-up after downtime

- **WHEN** the server restarts after missing one or more occurrences
- **THEN** missed occurrences are not executed and the next run happens at the next future occurrence

### Requirement: Runs execute only on the owner's runner

Every run SHALL execute on a runner that belongs to the automation's owner and is allowed to serve the automation's project, using the same project-to-runner rules as interactive threads. The system MUST NOT execute a run on another user's runner. The run SHALL act with the owner's identity.

#### Scenario: Run dispatched to owner's runner

- **WHEN** a run starts for an automation owned by user U on project P
- **THEN** the run's thread is created on a runner of U that may serve P, and the thread belongs to U

#### Scenario: Project pinned to a dedicated runner

- **WHEN** the automation's project is pinned to a dedicated runner of the owner
- **THEN** the run executes only on that runner or an explicitly granted one

#### Scenario: Owner's runner is offline

- **WHEN** a run starts and no eligible runner of the owner is available
- **THEN** no other user's runner is used, the run is recorded as failed with a reason stating the runner was unavailable, and it appears in the owner's run history

### Requirement: Runs are read-only threads

Each run SHALL create a new thread in the automation's project with source `automation`, local mode, and the automation's prompt, provider, model, and permission mode. The agent in that thread MUST NOT be able to use file-editing, file-writing, notebook-editing, or shell tools, on any provider. On a provider that applies no list of denied tools but has a read-only sandbox (Codex), the run's thread SHALL be a read-only thread: a command it runs writes nothing and has no network. A provider with neither SHALL be refused: saving an automation on it fails with the reason, and a run of one saved earlier fails to start with a reason the thread shows.

#### Scenario: Run thread is restricted

- **WHEN** a run's agent attempts to edit or write a file or run a shell command
- **THEN** the tool is unavailable to the agent

#### Scenario: Run cannot delegate

- **WHEN** an automation's agent runs, at its start or on a later wake
- **THEN** it is not offered the tool that starts another thread, whose agent would have the denied tools

#### Scenario: Run on Codex

- **WHEN** an automation on Codex runs
- **THEN** its thread is read-only and the agent runs in Codex's read-only permission profile

#### Scenario: Provider that cannot be held

- **WHEN** a run starts on a provider that applies neither a list of denied tools nor a read-only sandbox
- **THEN** no agent starts, and the run fails with the reason

#### Scenario: Run thread is visible to its owner

- **WHEN** a run starts
- **THEN** its thread appears in the owner's project with source `automation`, and the owner is notified that a run started

### Requirement: Runs are completed and summarized

When a run's thread reaches a terminal status (completed, failed, stopped, or interrupted), the system SHALL record the run's final status, its completion time, and a summary taken from the agent's last reply. A completed run SHALL be marked as having findings and stay pending review in the owner's inbox. A run that did not complete SHALL be marked failed and SHALL remain visible in the run history (it is not silently dismissed). The owner SHALL be notified when a run finishes. Completion SHALL NOT depend on polling or on the owner having a browser open.

#### Scenario: Run completes

- **WHEN** a run's thread reaches status completed
- **THEN** the run is marked completed with findings, a summary from the agent's last reply, and its completion time, and it is pending review in the inbox

#### Scenario: Run does not complete

- **WHEN** a run's thread ends with status failed, stopped, or interrupted
- **THEN** the run is marked failed with its completion time and remains visible in the automation's run history

#### Scenario: Owner is offline when the run finishes

- **WHEN** a run's thread finishes while the owner has no browser connected
- **THEN** the run is still recorded as finished and is visible the next time the owner opens the inbox

### Requirement: Run history is bounded

For each automation the system SHALL keep at most `maxRunHistory` completed runs visible, archiving the threads of older runs.

#### Scenario: History exceeds the limit

- **WHEN** a run completes and the automation now has more completed runs than `maxRunHistory`
- **THEN** the threads of the oldest runs beyond the limit are archived

### Requirement: Manual trigger

A user who may run an automation SHALL be able to trigger a run immediately, independent of its schedule and of whether it is enabled. The manual run SHALL follow the same runner, restriction, and recording rules as a scheduled run. Triggering an automation the caller cannot access SHALL return `404`.

#### Scenario: Owner triggers a run

- **WHEN** the automation's owner triggers it manually
- **THEN** a run starts immediately on the owner's runner and the response confirms it started

#### Scenario: Another user triggers it

- **WHEN** a user without access to the automation triggers it
- **THEN** the response is `404` and no run starts

### Requirement: Existing automations require re-enabling

When this capability is first deployed, every automation enabled at that moment SHALL be disabled once, so that no automation starts running without its owner deliberately re-enabling it. Automations created or enabled after the rollout are unaffected.

#### Scenario: Rollout

- **WHEN** the server first starts with this capability and an automation is enabled
- **THEN** the automation becomes disabled and does not run until its owner enables it again

#### Scenario: Re-enabled after rollout

- **WHEN** an owner re-enables an automation after the rollout
- **THEN** it runs on its schedule and stays enabled across later server restarts

### Requirement: Schedules are validated when saved

Creating or updating an automation SHALL refuse a schedule that is not a valid cron expression,
answering `400` with the reason, and SHALL leave the stored automation unchanged.

#### Scenario: Invalid cron on create

- **WHEN** a user creates an automation with the schedule `every morning`
- **THEN** the request is refused with `400` and no automation is created

#### Scenario: Invalid cron on update

- **WHEN** a user changes an enabled automation's schedule to `61 * * * *`
- **THEN** the request is refused with `400` and the automation keeps its previous schedule

### Requirement: An automation that will not run is reported

When the scheduler cannot schedule an enabled automation because its stored schedule is not valid,
the system SHALL record a failed activity for the automation's owner naming the automation and the
reason, at most once per automation each time it is scheduled. When a scheduled occurrence is
skipped because the automation's previous run is still running, the system SHALL record the skip for
the owner.

#### Scenario: Automation stored with a bad schedule

- **WHEN** the server starts with an enabled automation whose stored schedule does not parse
- **THEN** the owner has a failed activity saying that automation is not scheduled and why

#### Scenario: Occurrence skipped

- **WHEN** an occurrence is reached while the automation's previous run is still running
- **THEN** the owner has an activity saying the occurrence was skipped and since when the previous
  run has been running

### Requirement: A scheduled occurrence starts at most one run

The system SHALL start at most one run for each scheduled occurrence of an automation,
however many server processes are running. A server process SHALL start the run of an
occurrence only after it has recorded, in the database and in one conditional write, that
the automation's next occurrence is the one after it, and after it has recorded a claim of
that occurrence that no other process can record again, whatever the automation's stored
next run time holds; a process whose write or claim changes nothing SHALL start no run and
SHALL record no skip. A manual run SHALL NOT take or wait for an
occurrence.

#### Scenario: Two server processes reach the same occurrence

- **WHEN** two server processes reach the same occurrence of an enabled automation
- **THEN** exactly one run is started, and the automation's next run time is the following occurrence

#### Scenario: A process that reaches the occurrence late

- **WHEN** a server process reaches an occurrence that another process already took
- **THEN** it starts no run and records no skipped occurrence

#### Scenario: The next run time is moved back after the occurrence was taken

- **WHEN** a server process takes an occurrence, and another process that scheduled the
  automation just before that occurrence then writes the occurrence back as the next run time
- **THEN** the other process reaching the same occurrence starts no run and records no skip

#### Scenario: A manual run next to a scheduled one

- **WHEN** the owner triggers an automation manually just before its scheduled occurrence
- **THEN** the manual run starts, and the scheduled occurrence is still taken and handled by the overlap rule

#### Scenario: An automation whose next run time was never recorded

- **WHEN** an occurrence is reached for an automation that has no next run time stored
- **THEN** one process takes the occurrence and starts the run
