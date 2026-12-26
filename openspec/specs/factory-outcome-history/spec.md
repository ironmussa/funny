# factory-outcome-history Specification

## Purpose

Keeps a factory's figures comparable over time: what its runs cost, how they turned out in each calendar week or month, and how often they waited for a person, so a member can read one period against another.

## Requirements

### Requirement: A run has a cost

The system SHALL keep, for each run, the summed cost in USD of the agent threads that worked on it: its implementing threads and its role threads (triage, spec, review, comment triage). The cost of scoring threads SHALL be kept apart and SHALL NOT be part of the run's cost. The cost of a run that has ended SHALL stay the same after its threads are deleted. A run none of whose threads reported a cost SHALL have a cost that is "not recorded", not zero.

#### Scenario: A run with an implementing thread and a review thread

- **WHEN** a run's implementing thread cost 1.20 USD and its review thread cost 0.30 USD
- **THEN** the run's cost is 1.50 USD

#### Scenario: The run's threads are deleted after it ended

- **WHEN** a merged run's cost was 1.50 USD and its threads are later deleted
- **THEN** the run's cost is still 1.50 USD

#### Scenario: A provider that reports no cost

- **WHEN** every thread of a run reported a cost of zero
- **THEN** the run's cost is "not recorded", and the run is left out of cost figures

#### Scenario: A run ends, is retried and ends again

- **WHEN** a failed run with a cost of 0.80 USD is retried and its thread spends 0.50 USD more before it merges
- **THEN** the run's cost is 1.30 USD

### Requirement: The breakdown shows cost per run and per merged run

The outcome breakdown SHALL show, for each group of an implementing step, the total cost of its runs, the mean cost per run, and the cost per merged run: the total cost of the group's runs with a recorded cost, merged or not, divided by the number of those runs that merged. It SHALL show beside them how many runs have a recorded cost. For a role step's group it SHALL show the total and mean cost of that role's threads.

#### Scenario: Runs that did not merge count toward the cost of a merged run

- **WHEN** a group has 4 runs with recorded costs of 1, 1, 2 and 4 USD and only the first two merged
- **THEN** the group shows a total of 8 USD, a mean of 2 USD per run and 4 USD per merged run, over 4 runs with a cost

#### Scenario: No merged run in the group

- **WHEN** a group has runs with a cost and none merged
- **THEN** the cost per merged run is shown as not available, not as zero

#### Scenario: A member who cannot see the factory

- **WHEN** a user without a role in the project asks for the breakdown
- **THEN** the answer is not found, as for the breakdown without cost

### Requirement: Figures are available per calendar period

The system SHALL answer, for one project, the factory's figures for each of the last calendar weeks (up to 26) or months (up to 12), in UTC, a week starting on Monday. A run SHALL belong to the period it started in. For each period the answer SHALL give the number of runs, the number merged, the share whose first review passed, the mean number of agent fixes, the red CI rounds, the median time to merge, the cost figures, the person-wait figures, the merge durability figures, each scorer's share passing, and the flow versions and models that ran in it. A period without runs SHALL be present and marked empty, with no zero-valued figures.

#### Scenario: Two months side by side

- **WHEN** a member asks for the last 3 months and the factory started 20 runs in the first, 0 in the second and 12 in the third
- **THEN** the answer has three periods in order, the first with 20 runs, the second marked empty, the third with 12 runs

#### Scenario: A run that started in one week and merged in the next

- **WHEN** a run started on a Sunday and merged on the following Tuesday
- **THEN** it is counted, merged, in the week it started

#### Scenario: The flow changed in a period

- **WHEN** runs of one month read the flow at two different commits
- **THEN** that period names both flow versions

### Requirement: A period that can still change is marked open

The system SHALL mark a period as open while it is the current period, while any of its runs has not ended, or while any of its merged runs is still inside its durability watch. Figures of an open period SHALL be shown, with that mark.

#### Scenario: Last week has a run still waiting for a person

- **WHEN** a run that started last week is waiting for a person
- **THEN** last week is marked open

#### Scenario: A merge from last week is still watched

- **WHEN** every run of last week ended and one merged 5 days ago
- **THEN** last week is marked open

#### Scenario: An old period

- **WHEN** every run of a month ended and every merge of it was watched to the end
- **THEN** the month is not marked open, and its figures no longer change

### Requirement: The grouped breakdown can be read for one period

The outcome breakdown grouped by step, provider, model and flow version SHALL be answerable for one calendar period as well as for a rolling window of 7, 30 or 90 days.

#### Scenario: Drilling into a month

- **WHEN** a member opens the breakdown for one month in which two models implemented runs
- **THEN** the breakdown shows a row per model with the figures of that month's runs only

### Requirement: The breakdown shows how often runs waited for a person

The outcome breakdown SHALL show, for each group of an implementing step, computed from the gate outcome records of its runs: the mean number of times a run was held until a person acted, the median time those holds lasted, and the number of merged runs that no person had to act on, beside the number of merged runs. A hold still open on a run that waits for a person or has ended SHALL count as a wait for a person. A hold the agent or the factory resolved by itself SHALL NOT count.

#### Scenario: A run a person approved

- **WHEN** a run was held once at merge until a member approved it, and merged
- **THEN** it counts one wait for a person and is not among the merged runs nobody acted on

#### Scenario: A run the agent got past a failed review

- **WHEN** a run's first review failed, the agent fixed the code, the second review passed and the run merged with no person acting
- **THEN** it counts no wait for a person and is among the merged runs nobody acted on

#### Scenario: A run stopped while it waited

- **WHEN** a run was held for a person and was stopped before anyone acted
- **THEN** it counts one wait for a person

#### Scenario: Runs from before gate outcomes were recorded

- **WHEN** a group's runs have no gate outcome record at all
- **THEN** the person-wait figures of the group are shown as not recorded
