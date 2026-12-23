# Spec Delta

## ADDED Requirements

### Requirement: The reviewer judges three axes apart

The review of a whole pull request SHALL judge three axes separately and report each finding under one of them:

- **Spec**: whether the change does what the issue, or the run's contract, asks, correctly and without behavior nobody asked for, and whether its regression test is valid and no test or check was weakened.
- **Standards**: whether the change follows the repository's written standards, plus code smells.
- **Defects**: bugs, races, broken callers, data loss and security problems that the change introduces or newly makes reachable, whether or not the issue mentions them.

When the reviewer's provider has sub-agents, each axis SHALL be judged with a fresh context. The reviewer SHALL be told not to report under Defects a problem that existed before the change and that the change does not make reachable.

A `critical` or `high` finding under Spec or Defects SHALL block the merge. A Standards finding SHALL block only when it is `critical` or `high` and cites a written rule. The review posted on the pull request SHALL show the findings of each axis apart. A verdict stored before this change SHALL stay readable and keep its effect.

#### Scenario: A security problem the issue does not mention

- **WHEN** the reviewer reports a `high` finding under Defects because a new route returns another user's data, and the change meets every case of the issue
- **THEN** the review does not allow the merge and the finding goes back to the implementer

#### Scenario: A minor defect

- **WHEN** a review's only finding is a `low` one under Defects
- **THEN** the review allows the merge and the pull request comment shows the finding under Defects

#### Scenario: Findings on every axis

- **WHEN** a review has findings under Spec, Standards and Defects
- **THEN** the pull request comment shows three sections, one per axis

#### Scenario: A provider without sub-agents

- **WHEN** the reviewer's provider cannot start sub-agents
- **THEN** the reviewer is asked to judge the three axes one after the other and to keep their findings apart

#### Scenario: An integration merge

- **WHEN** the reviewer judges only what an integration merge settled
- **THEN** it is asked to report its findings under Defects, and a `high` one blocks the merge

#### Scenario: A verdict from before the change

- **WHEN** a run holds a stored verdict whose findings are under Spec or Standards, or have no axis
- **THEN** the verdict is read and allows or blocks the merge as it did before

### Requirement: The built-in flows ask the implementer to test first and review its diff

The implementing prompt of the built-in flows SHALL ask the implementer, for a change that needs a regression test:

- to reproduce a bug with a command it has run and seen fail before it decides the cause, and to say so in the pull request when it could not;
- to write the failing test before the code that makes it pass, one case at a time, with expected values that do not come from the code under test.

It SHALL also ask the implementer to review its own diff before it opens the pull request, for cases of the issue left out, defects and security problems, and to fix what it finds. The prompt SHALL NOT ask it to wait for or confirm anything with a person. The self-review SHALL NOT count as the run's review, and the reviewer SHALL NOT be told of its result.

#### Scenario: A run of a built-in flow

- **WHEN** a run of `issue-to-merge` or `issue-to-pr` starts its implementer with the built-in prompt
- **THEN** the prompt asks for the reproduction, the test first and the review of its own diff before the pull request

#### Scenario: The self-review found nothing

- **WHEN** the implementer reviewed its diff, found nothing and opened the pull request
- **THEN** the run still needs a passing verdict of the independent review to merge
