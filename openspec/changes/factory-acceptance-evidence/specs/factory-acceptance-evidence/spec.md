# Spec Delta

## Purpose

Makes a factory run show, for each thing its issue asks, whether the change does it and what proves it, so a green change that does not solve its issue is caught before it merges.

## ADDED Requirements

### Requirement: Every criterion is answered with evidence

The review of a whole pull request SHALL answer every acceptance criterion of the run's contract, for the commit it judges, as `met`, `not_met` or `unverified`. A `met` answer SHALL name its evidence: a test, a place in the code, or a CI check of the commit. A `not_met` or `unverified` answer SHALL say why. A result that leaves a criterion out, or that answers `met` without evidence, SHALL be invalid.

#### Scenario: All criteria are met

- **WHEN** a contract has three criteria and the reviewer answers each `met` with its evidence
- **THEN** the run's detail shows the three criteria with their evidence

#### Scenario: A criterion is left out

- **WHEN** the reviewer answers two of three criteria
- **THEN** the result is invalid and the reviewer is asked once to emit it again

#### Scenario: Met without evidence

- **WHEN** the reviewer answers a criterion `met` and names no evidence
- **THEN** the result is invalid

### Requirement: The issue's own problem is always a criterion

For a run with an issue, the review SHALL also answer whether the change solves the problem the issue reports, at its cause, judged against the issue's text and not only against the contract. This SHALL apply to a run without a contract too. Where an approved spec decided something different from the issue, the spec SHALL win.

#### Scenario: The contract has the wrong cause

- **WHEN** an issue reports a slow login, the contract asks for a cache, the change adds it, and the reviewer finds the slow query untouched
- **THEN** the contract's criterion can be `met`, the issue's problem is `not_met`, and the change does not merge

#### Scenario: The issue cannot be read

- **WHEN** the issue's text could not be read for the review
- **THEN** the issue's problem is answered `unverified`

#### Scenario: The spec narrowed the issue

- **WHEN** an approved spec leaves out part of what the issue asked
- **THEN** that part missing from the change does not make the issue's problem `not_met`

### Requirement: An unmet criterion goes back to the implementer

A criterion answered `not_met` SHALL block the merge and SHALL reach the implementer as a `high` finding, within the review loop's limit, whatever verdict the reviewer gave and whatever the factory's setting is.

#### Scenario: A pass with an unmet criterion

- **WHEN** the reviewer answers `pass` and one criterion is `not_met`
- **THEN** the change does not merge and the implementer gets that criterion with the reviewer's reason

### Requirement: Evidence that does not exist verifies nothing

The system SHALL treat a `met` criterion as `unverified` when its evidence names a file the commit does not have, or a check that is not among the commit's checks or is not green when the merge is decided.

#### Scenario: An invented test

- **WHEN** a criterion is `met` with a test file that is not in the commit
- **THEN** the criterion counts as `unverified`

#### Scenario: A check that is still running

- **WHEN** a review that started with the checks names the typecheck as evidence, and the typecheck is green when the run reaches its merge
- **THEN** the criterion counts as `met`

### Requirement: Unverified criteria are reported or hold the merge

A factory SHALL have a setting for unverified criteria: `report`, the default, or `hold`. With `report` the merge SHALL go on, and the run SHALL show the criteria and record what the gate would have done. With `hold` the run SHALL wait for a member, naming the criteria. An unverified criterion SHALL NOT be sent to the implementer. The setting SHALL apply to a run that merges alone and to one that merges in a batch. The factory's definition file may set it, and a member's own setting wins over the file.

#### Scenario: Reporting

- **WHEN** the setting is `report` and one criterion is `unverified`
- **THEN** the run merges if nothing else holds it, and its detail lists that criterion as unverified

#### Scenario: Holding

- **WHEN** the setting is `hold` and one criterion is `unverified`
- **THEN** the run waits for a person, the board says it has criteria to verify, and nothing is merged

#### Scenario: A batch

- **WHEN** the setting is `hold` and a batch is formed with a run that has an unverified criterion
- **THEN** that run is not merged with the batch

#### Scenario: A review from before this capability

- **WHEN** a run's passing review was stored before criteria were answered
- **THEN** this setting does not hold it

### Requirement: Only a member accepts unverified criteria

A member who may steer the project SHALL be able to accept a held run's unverified criteria, for the commit and the list they were shown. The acceptance SHALL be recorded with who and when. It SHALL NOT replace the approval of a high-risk change, and no agent SHALL be able to give it.

#### Scenario: A member checked it by hand

- **WHEN** a member accepts the one criterion a run is held for
- **THEN** the run goes on to its merge and its detail shows who accepted it

#### Scenario: The commit changed

- **WHEN** a member accepts criteria shown for commit A and the head is now commit B
- **THEN** the acceptance is refused and the run stays held

#### Scenario: Also high risk

- **WHEN** a member accepts the criteria of a run whose change is high risk and not approved
- **THEN** the run waits for the merge approval

#### Scenario: An agent asks

- **WHEN** an agent of the owner's thread tries to accept a run's criteria
- **THEN** it has no tool that does it

### Requirement: Answers hold for the reviewed change

Answers and their acceptance SHALL hold for one commit. They SHALL follow the run to a commit that only merges the base branch, or whose integration was reviewed for what it settled. A commit with new work SHALL be answered again.

#### Scenario: The base moved

- **WHEN** a member accepted the criteria of commit A and the merge brings the base into it as commit B
- **THEN** the answers and the acceptance hold for B

#### Scenario: A new fix

- **WHEN** the implementer pushes new work after the acceptance
- **THEN** the new commit is reviewed, and its criteria are answered again
