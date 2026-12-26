# factory-scorers Specification

## Purpose

Grades the factory's finished work against rubrics kept in the repository, so quality that the stored counters cannot show is measured over time.

## Requirements

### Requirement: Live runs are scored by the factory's watcher

The system SHALL start the scoring of a live run from the factory's watcher, for every enabled factory whose repository declares an active scorer, without a member asking. It SHALL run at most one scoring thread per factory at a time, SHALL start none while the factory's enabler is paused by an account usage limit, and SHALL NOT take one of the factory's concurrency slots. A scoring thread that cannot start or does not answer SHALL be recorded as a failed score and SHALL NOT be retried for that run and scorer.

#### Scenario: A run merges in a factory with a scorer

- **WHEN** a run merges and the repository has an active scorer with sampling rate 100 that targets it
- **THEN** a scoring thread starts within the watcher's next ticks, and a score is stored when it answers

#### Scenario: Two runs to score at once

- **WHEN** two runs of one factory are due for scoring
- **THEN** the second scoring thread starts after the first has ended

#### Scenario: The enabler's account is paused

- **WHEN** the factory's enabler is paused by an account usage limit
- **THEN** no scoring thread starts until the pause lifts

#### Scenario: The factory is at its concurrency limit

- **WHEN** every concurrency slot of the factory is taken by runs
- **THEN** a due scoring thread still starts

#### Scenario: The server restarts with a scoring thread running

- **WHEN** the server restarts while a scoring thread runs
- **THEN** the same thread's answer is stored when it ends, and no second thread is started for that run and scorer

### Requirement: A scorer may grade runs that ended without merging

A scorer SHALL be able to declare the run outcomes it grades, from `merged`, `failed`, `stopped` and `no_change`; a scorer that declares none SHALL grade merged runs only. A run that ended without merging SHALL be graded only after it has stayed ended for 24 hours. The scoring thread SHALL receive, besides the rubric and the issue's text, the run's outcome, its failure reason, its review verdicts and the pull request's diff when the run has a pull request. The system SHALL store with each score the outcome that was graded, and SHALL grade a run again when it later ends with a different outcome a scorer declares.

#### Scenario: A scorer without declared outcomes

- **WHEN** a scorer declares no outcomes and a run fails
- **THEN** the failed run is not scored by it

#### Scenario: A scorer for failed runs

- **WHEN** a scorer declares `failed` and a run failed 24 hours ago and is still failed
- **THEN** the run is scored, and the score is stored with outcome `failed`

#### Scenario: A failed run is retried within the day

- **WHEN** a run fails and a member retries it 2 hours later
- **THEN** the failed outcome is not scored

#### Scenario: A failed run that later merges

- **WHEN** a run was scored as `failed`, is retried a week later and merges, and the scorer declares both outcomes
- **THEN** the run has two scores from that scorer, one for `failed` and one for `merged`

#### Scenario: A run that ended without a pull request

- **WHEN** a scorer grades a run that stopped before it opened a pull request
- **THEN** the scoring thread is told there is no diff, and still answers a declared label

#### Scenario: An outcome that is not allowed

- **WHEN** a scorer file declares an outcome outside `merged`, `failed`, `stopped` and `no_change`
- **THEN** the scorer is reported as invalid and never runs

### Requirement: Scores are reported by graded outcome

The outcome breakdown SHALL show a scorer's scored runs and share passing separately for merged runs and for runs that ended without merging, and SHALL NOT add the two into one share.

#### Scenario: A scorer with both kinds of score

- **WHEN** a scorer scored 10 merged runs of a group with 8 passing and 4 failed runs with 1 passing
- **THEN** the group shows 8 of 10 for merged runs and 1 of 4 for runs that did not merge
