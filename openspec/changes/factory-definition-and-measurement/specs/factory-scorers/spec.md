# Spec Delta

## Purpose

Grades the factory's finished work against rubrics kept in the repository, so quality that the stored counters cannot show is measured over time.

## ADDED Requirements

### Requirement: A scorer is a rubric file in the repository

The system SHALL read scorers from `.funny/scorers/<slug>/scorer.md` on the default branch. A scorer SHALL declare a unique name, a target (a list of flow steps, or the whole run), at least two labels each with a score, a passing score, and a sampling rate from 0 to 100; its body SHALL be the rubric. The system SHALL report an invalid scorer in the factory's settings and SHALL NOT run it.

#### Scenario: A valid scorer

- **WHEN** the default branch has a scorer with labels `good` (score 1) and `poor` (score 0), passing score 1 and a non-empty rubric
- **THEN** the factory's settings list the scorer as active

#### Scenario: Labels that cannot fail

- **WHEN** every label of a scorer has a score at or above its passing score
- **THEN** the scorer is reported as invalid and never runs

#### Scenario: An empty rubric

- **WHEN** a scorer file has frontmatter and no body
- **THEN** the scorer is reported as invalid

### Requirement: Merged runs are scored by a read-only role

After a run merges, the system SHALL grade it with each active scorer whose target the run has, subject to sampling, on a read-only thread that receives the rubric, the issue's text, the pull request's diff and the review verdicts. The system SHALL store, per run and scorer, the label, its score, a short rationale and the commit the scorer file was read at.

#### Scenario: A run is scored

- **WHEN** a run merges and a scorer with sampling rate 100 targets its implementing step
- **THEN** one score is stored for that run and scorer, with a label from the scorer's declared set

#### Scenario: An answer outside the labels

- **WHEN** the scoring role answers a label the scorer does not declare
- **THEN** no label is stored, and the score is recorded as failed

#### Scenario: Several server processes

- **WHEN** two server processes see the same merged run
- **THEN** one scoring thread is started for each scorer, not two

### Requirement: Sampling is stable and bounded

The system SHALL decide whether a run is sampled for a scorer from the run and the scorer alone, so the same run gets the same decision every time. A sampling rate of 0 SHALL disable the scorer. The system SHALL stop starting scoring threads for a factory once its daily limit is reached and SHALL count the skipped runs as not sampled.

#### Scenario: Restart between merge and scoring

- **WHEN** the server restarts after a run merged and before it was scored
- **THEN** the run is sampled or not exactly as it would have been without the restart

#### Scenario: Daily limit reached

- **WHEN** a factory already started its daily limit of scoring threads and another run merges
- **THEN** the run is not scored and is counted as not sampled

### Requirement: A score never changes a run

The system SHALL NOT use a score in admission, review, risk classification or merge.

#### Scenario: A failing score on a merged run

- **WHEN** a scorer gives a merged run a label below its passing score
- **THEN** the run stays merged, no pull request is reopened, and only the figures change

### Requirement: Scores appear in the outcome breakdown

The outcome breakdown SHALL show, per scorer and per group, the number of scored runs and the share at or above the passing score.

#### Scenario: A scorer with results

- **WHEN** 10 runs of a group were scored by a scorer and 7 reached its passing score
- **THEN** the group's row shows 7 of 10 for that scorer
