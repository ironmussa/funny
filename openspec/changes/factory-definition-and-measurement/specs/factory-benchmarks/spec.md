# Spec Delta

## Purpose

Compares agent configurations on issues the repository already solved, pinned to the commit they started from, so a member chooses models per stage from measured results.

## ADDED Requirements

### Requirement: A suite is a file of pinned tasks and configurations

The system SHALL read benchmark suites from `.funny/benchmarks/<suite>/suite.yaml` on the default branch. A suite SHALL declare a unique name, tasks that each name an issue and a base commit as a full 40-character SHA, named configurations that each set the agents of stages, and an optional maximum number of trials. The system SHALL report an invalid suite and SHALL NOT offer to run it.

#### Scenario: A valid suite

- **WHEN** a suite declares 3 tasks and 2 configurations
- **THEN** the factory view lists the suite with 6 trials

#### Scenario: A short commit

- **WHEN** a task's base commit is not a full SHA
- **THEN** the suite is reported as invalid, naming the task

### Requirement: A member starts a suite by hand, within a trial limit

The system SHALL start a suite only when a member who can manage the project asks for it, after showing the number of trials. It SHALL refuse a start whose trial count is over the suite's maximum, or over 20 when the suite declares none. The system SHALL NOT start a suite on a schedule or from an event.

#### Scenario: Over the limit

- **WHEN** a suite would run 30 trials and declares no maximum
- **THEN** the start is refused with the count and the limit

#### Scenario: A member without manage access

- **WHEN** a member who can only steer the project asks to start a suite
- **THEN** the system answers forbidden

### Requirement: A trial never opens or merges a pull request

A trial SHALL implement the task's issue from the task's base commit with the configuration's agents and then run the regression proof on the result. A trial SHALL NOT open a pull request, wait for CI, request a review or merge, and SHALL NOT appear among the factory's runs. The branch a trial pushed SHALL be deleted when the trial ends.

#### Scenario: A trial completes

- **WHEN** a trial's agent finishes and the regression proof passes for its commit
- **THEN** the trial is recorded as proved, no pull request exists for it, and its branch is gone from the repository

#### Scenario: The board during a suite

- **WHEN** a suite is running
- **THEN** the factory's board and run list show no trial

### Requirement: A trial does not see the solution

A trial's checkout SHALL contain only the base commit and its ancestors, and the issue text given to its agent SHALL be the issue's body and the comments written before the issue's original run started.

#### Scenario: The agent looks for the fix in history

- **WHEN** a trial's agent lists every commit in its checkout
- **THEN** no commit made after the base commit is present

#### Scenario: A comment links the merged pull request

- **WHEN** the issue has a later comment linking the pull request that solved it
- **THEN** the trial's agent does not receive that comment

### Requirement: Trials yield to live runs

Trials SHALL count toward the factory's concurrency limit, and a queued issue SHALL be admitted before a queued trial.

#### Scenario: An issue arrives during a suite

- **WHEN** the factory is at its limit with trials queued and an issue is admitted to the queue
- **THEN** the issue starts in the next free slot, before any queued trial

### Requirement: Results compare configurations per task

For a finished suite run the system SHALL show, per configuration, the number of trials, how many were proved, each scorer's labels, the median duration and the mean number of agent fixes, and per task the result of each configuration. It SHALL show counts beside every share and SHALL mark a result whose trial ran without an enforced network policy.

#### Scenario: Two configurations

- **WHEN** a suite of 5 tasks finishes with configuration A proved on 4 and configuration B on 2
- **THEN** the results show A as 4 of 5 and B as 2 of 5, and a row per task with both outcomes

#### Scenario: No scorers configured

- **WHEN** the repository declares no scorer
- **THEN** the results show the proof outcome, duration and agent fixes, and no label column

### Requirement: A member can cancel a suite run

The system SHALL let a member who can manage the project cancel a running suite; running trials SHALL be stopped and their branches deleted.

#### Scenario: Cancel mid-run

- **WHEN** a member cancels a suite with two trials running and three queued
- **THEN** the two agents are stopped, all five trials are recorded as cancelled, and no trial branch remains
