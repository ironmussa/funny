# Spec Delta

## ADDED Requirements

### Requirement: A flow run's end is decided from the stored run

When a factory run's flow ends, the system SHALL decide how the run ends from the run as it is
stored at that moment and from the flow's result, never from a record of the writes its steps
attempted. A write a step attempted that did not take effect (refused by the run's transitions,
or made after the run was stopped) SHALL NOT change how the run ends. The outcomes and what each
writes SHALL be:

- the flow was stopped, or the run is no longer in flight (held by triage, ended by a step,
  stopped, merged, put on hold): nothing is written;
- the flow failed after a step parked the run for a person: the failed step is noted and the
  member is notified;
- the flow failed and no agent ever ran, and the run was not reopened: the run is dropped (a run
  a person sent goes back in line);
- the flow failed with the run's pull request open: the run parks in `waiting_human` at the
  failed step, with the reason, and the member is notified;
- the flow failed otherwise: the run ends `failed` at the failed step, with the reason;
- the flow completed for a run without an issue that opened no pull request: the run ends `done`;
- the flow completed otherwise: the run parks in `waiting_human` and the member is notified.

When the stored run cannot be read at that moment, the system SHALL write nothing and log the
failure.

#### Scenario: A triage hold whose write was refused

- **WHEN** triage asks to hold a run on its issue, the write is refused because the run had
  already moved on, and the flow then fails with the run's pull request open
- **THEN** the run parks in `waiting_human` at the failed step, as its stored state says, and is
  not left in flight

#### Scenario: A step parked the run before the flow failed

- **WHEN** the merge step parks a run in `waiting_human` for a high-risk change and the flow
  then ends failed
- **THEN** the run stays in `waiting_human` with the merge step as its step, and the member is
  notified

#### Scenario: No agent ever ran

- **WHEN** a run's flow fails before any agent thread is recorded on it, and it was not reopened
  by a retry
- **THEN** a labelled issue's run is removed and a sent issue's run goes back in line

#### Scenario: The run was stopped while its flow ran

- **WHEN** a member stops a run and its flow ends
- **THEN** nothing more is written to the run

#### Scenario: The stored run cannot be read

- **WHEN** reading the run fails as its flow ends
- **THEN** nothing is written, the failure is logged, and the run stays as stored
