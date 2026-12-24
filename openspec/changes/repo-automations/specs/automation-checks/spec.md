## Purpose

Lets an automation look for problems with a command before it starts an agent, so an agent works only on what is new.

## ADDED Requirements

### Requirement: A check runs before the agent

When an automation has a check command, each run SHALL first execute it on a runner of the automation's owner, chosen by the same rules as the run's thread, in a clean checkout of the head of the project's default branch. It SHALL NOT read or change the member's own checkout, and SHALL NOT receive project secrets or funny's credentials. An automation without a check SHALL start its agent directly.

#### Scenario: The member is working on another branch

- **WHEN** a check runs while the member's checkout has another branch and unsaved work
- **THEN** the check sees the default branch, and the checkout is not changed

#### Scenario: The owner's runner is offline

- **WHEN** a run with a check starts and no eligible runner of the owner is available
- **THEN** the run is recorded as failed with that reason and no other user's runner is used

### Requirement: The output of a check is a list of findings

Each non-empty line of the check's standard output SHALL be one finding, identified by the `id` of a JSON object when the line is one, and otherwise by its text. A check that ends with an exit code not listed as good, exceeds its time, or exceeds the output limits SHALL fail the run without starting an agent and without changing any stored finding.

#### Scenario: The tool exits 1 because it found something

- **WHEN** a check whose good exit codes are 0 and 1 ends with 1 and prints three lines
- **THEN** the run has three findings

#### Scenario: The tool is broken

- **WHEN** a check ends with an exit code that is not listed
- **THEN** the run fails with the end of its error output, and no finding is considered gone

### Requirement: Only new findings start the agent

The system SHALL start the agent only when the check gave findings that no completed run has handled, and SHALL give it only those, at most 50 per run, the oldest first. A finding SHALL count as handled only when its run completed. A finding that disappeared and came back SHALL be new again.

#### Scenario: Nothing new

- **WHEN** a check gives only findings that were already handled
- **THEN** no agent starts and the run completes as having no findings

#### Scenario: Large backlog

- **WHEN** the first check gives 120 findings
- **THEN** the agent gets 50, and the others are given to the following runs

#### Scenario: The agent fails

- **WHEN** the agent of a run with new findings fails
- **THEN** the same findings are given to the next run

### Requirement: The agent of a checked automation is read-only

An automation with a check SHALL run its agent in a read-only thread, and SHALL be refused on a provider that cannot hold one. The findings SHALL reach the agent as a file outside the checkout, never as text of its prompt.

#### Scenario: Provider without read-only threads

- **WHEN** a member saves an automation with a check on a provider other than Claude or Codex
- **THEN** it is refused with the reason

### Requirement: Only a member sets a check command

A check command SHALL be set or approved only by a member in their own browser session. An agent's automation tools SHALL refuse it.

#### Scenario: An agent asks for a check

- **WHEN** a thread's agent creates or updates an automation with a check command
- **THEN** the request is refused and nothing is changed

#### Scenario: Trying a check

- **WHEN** a member tries the check of the automation they are editing
- **THEN** they see its findings or its error, and no finding is stored and no agent starts
