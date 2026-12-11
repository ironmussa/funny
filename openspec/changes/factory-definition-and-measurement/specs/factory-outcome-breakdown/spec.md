# Spec Delta

## Purpose

Shows how a factory's runs turned out per step, per agent and per version of its flow, so a member can tell whether a prompt or model change improved the factory's work.

## ADDED Requirements

### Requirement: Outcome figures are grouped by step, agent and flow version

The system SHALL answer, for one project and a window of 7, 30 or 90 days, the factory's outcome figures grouped by flow step, provider, model and flow version. For each group it SHALL give the number of runs, the share whose first review passed, the mean number of agent fixes, the number of CI rounds that ended red, the number of runs merged, the median duration of the step and the median time to merge.

#### Scenario: Two models implemented runs in the window

- **WHEN** a member opens the breakdown for 30 days and the factory ran its implementing step with model A on 12 runs and with model B on 8 runs
- **THEN** the breakdown shows one row for the implementing step with model A over 12 runs and one with model B over 8 runs, each with its own figures

#### Scenario: The flow changed inside the window

- **WHEN** runs in the window read the flow at two different default-branch commits
- **THEN** the breakdown shows separate rows for each commit and names each commit

#### Scenario: No runs in the window

- **WHEN** the window holds no run of the project's factory
- **THEN** the breakdown is empty and says so, with no zero-valued rows

### Requirement: Figures cover the whole window

The breakdown SHALL be computed over every run of the member's factory in the window, regardless of the filters and the page of the run list.

#### Scenario: The run list is filtered

- **WHEN** a member filters the run list to failed runs and opens the breakdown
- **THEN** the breakdown's figures are the same as with no filter

### Requirement: A run records the agent of each role and the version of a built-in flow

The system SHALL record on a run the provider, model and effort each read-only role (triage, review) ran with, and, for a run on a built-in flow, the server version the flow came from.

#### Scenario: A review runs

- **WHEN** a run's review role starts
- **THEN** the run stores the provider, model and effort the review resolved to, and the breakdown groups the review step by them

#### Scenario: A run from before this capability

- **WHEN** a run in the window has no recorded role agent
- **THEN** its role steps appear under "not recorded" and are left out of every per-agent row

### Requirement: Only the factory's member reads its breakdown

The system SHALL answer the breakdown only to a member who can see the project, and only for that member's own factory.

#### Scenario: A user without a role on the project asks

- **WHEN** a user with no role on the project requests its breakdown
- **THEN** the system answers not found
