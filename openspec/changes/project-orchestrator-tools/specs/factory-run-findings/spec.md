# Spec Delta

## Purpose

Keeps what the agent implementing a factory run noticed outside its ticket (a
bug elsewhere, a flaky test, debt, a follow-up the ticket did not ask for), so
it becomes an issue someone decides on instead of being lost in a thread.

## ADDED Requirements

### Requirement: The implementing thread reports a finding

The system SHALL let the thread implementing a factory run report a finding for
its own run: a kind (bug, flaky test, debt, follow-up), a title, a description
and optional file paths. The run SHALL be the one the thread implements, taken
from the stored thread; the agent names no run. Sizes and the number of findings
per run SHALL be bounded.

#### Scenario: Finding recorded

- **WHEN** the agent implementing a run reports a flaky test with its file path
- **THEN** the run has one open finding with that kind, title, description and path

#### Scenario: Not an implementing thread

- **WHEN** a thread that implements no run, or a read-only role thread of a run, reports a finding
- **THEN** the call is refused and nothing is recorded

#### Scenario: Past the bound

- **WHEN** a run already holds its maximum number of findings and its agent reports another
- **THEN** the finding is refused and the agent is told the limit

### Requirement: The implementing agent is told when to report

The system SHALL tell the agent implementing a run, in its instructions, to
report what it finds outside its ticket instead of fixing it, and to keep
working on the ticket.

#### Scenario: Instruction present

- **WHEN** a run's implementing agent starts
- **THEN** its instructions say what a finding is and that it is reported, not fixed

### Requirement: A run shows its findings

The system SHALL show a run's findings in the run view an agent reads and in the
board's run detail: kind, title, description, paths, state, and the issue a
finding became. To an agent, a finding's text SHALL be marked as data another
agent wrote.

#### Scenario: Agent reads a run with findings

- **WHEN** an agent reads a run that has two open findings
- **THEN** the answer lists both, each marked as reported by the implementing agent

#### Scenario: Run without findings

- **WHEN** a run has no findings
- **THEN** its view shows none and no empty section

### Requirement: A finding is open, becomes an issue once, or is dismissed

A finding SHALL be `open`, `issue opened` or `dismissed`. Opening an issue for a
finding SHALL record the issue's number on it and move it to `issue opened`, and
SHALL be possible once: a second attempt answers with the issue already
recorded. A member on the board and an agent that may control the run SHALL be
able to dismiss an open finding with a reason. A finding's state SHALL never
change its run.

#### Scenario: Issue from a finding

- **WHEN** an agent opens an issue naming a run's open finding
- **THEN** the issue is opened, links back to the run, and the finding shows that issue's number

#### Scenario: Same finding twice

- **WHEN** two calls ask to open an issue for the same open finding at once
- **THEN** one issue is opened and both calls answer with its number

#### Scenario: Dismissed

- **WHEN** a member dismisses an open finding with a reason
- **THEN** the finding shows as dismissed with the reason and no issue can be opened from it

### Requirement: No factory decision reads a finding

The system SHALL NOT let a finding change admission, review, the merge gate, the
merge or the run's state. A run with open findings SHALL merge as it would
without them.

#### Scenario: Merge with open findings

- **WHEN** a run that passes every gate has three open findings
- **THEN** it merges, and the findings stay open on the merged run

### Requirement: A new finding reaches a subscribed thread

The system SHALL treat a finding reported on a covered run as a run event for a
thread subscribed to that run, named by its kind and the run, without its text.

#### Scenario: Subscribed orchestrator

- **WHEN** a covered run's agent reports a finding while a subscribed thread is idle
- **THEN** the thread is woken with the run and the finding's kind, and reads the text through the run view
