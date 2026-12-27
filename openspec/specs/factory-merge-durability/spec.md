# factory-merge-durability Specification

## Purpose

Records what happened to a merged run's change in the 14 days after its merge (its issue reopened, its merge reverted, a follow-up issue opened), so the factory's figures show merges that did not hold and not only merges.

## Requirements

### Requirement: A merged run is watched for 14 days

The system SHALL watch every run that merges for 14 days from its merge, and SHALL record for it exactly one result: `watching` while the 14 days run, then `held` when they end with no signal, or `regressed` at the first signal. A `regressed` or `held` result SHALL be final. The system SHALL check a watched run at least once an hour and once after its 14 days end.

#### Scenario: Nothing happens for 14 days

- **WHEN** a run merged 14 days ago and no signal was seen
- **THEN** its result becomes `held`

#### Scenario: A signal on day 3

- **WHEN** a signal is seen 3 days after the merge
- **THEN** the result becomes `regressed` with that signal, its reference and the time it was seen, and the run is watched no more

#### Scenario: The issue is closed again after it was reopened

- **WHEN** a run's result is `regressed` because its issue was reopened, and the issue is closed again a day later
- **THEN** the result stays `regressed`

#### Scenario: Several server processes

- **WHEN** two server processes see the same signal for the same run
- **THEN** one result is recorded

#### Scenario: The server was down when the 14 days ended

- **WHEN** the server starts 16 days after a merge that was being watched
- **THEN** the run is checked once for signals inside its 14 days, and its result becomes `regressed` or `held` accordingly

### Requirement: Three signals mark a merge that did not hold

The system SHALL treat as a signal, when it happened after the run's merge and inside its 14 days:

- `reopened`: the run's issue was reopened.
- `reverted`: a commit on the branch the run merged into reverts the run's merge commit.
- `follow_up`: an issue, not a pull request, was opened and references the run's issue or its pull request.

When several signals are present at one check, the system SHALL record the first of `reverted`, `reopened`, `follow_up`.

#### Scenario: The issue is reopened

- **WHEN** a run merged and closed issue 33, and issue 33 is reopened 2 days later
- **THEN** the run's result is `regressed` with signal `reopened`

#### Scenario: The merge is reverted

- **WHEN** a commit whose message says it reverts the run's merge commit lands on the branch the run merged into
- **THEN** the run's result is `regressed` with signal `reverted` and that commit

#### Scenario: A follow-up issue

- **WHEN** a new issue that mentions the run's pull request is opened 5 days after the merge
- **THEN** the run's result is `regressed` with signal `follow_up` and that issue's number

#### Scenario: A pull request mentions the issue

- **WHEN** a pull request, not an issue, mentions the run's issue after the merge
- **THEN** it is not a signal

#### Scenario: A reference from before the merge

- **WHEN** an issue opened before the merge mentions the run's issue
- **THEN** it is not a signal

#### Scenario: A run without an issue

- **WHEN** a run started by a trigger, with no issue, merges
- **THEN** it is watched for `reverted` and for a `follow_up` that references its pull request only

#### Scenario: Revert and reopen at the same check

- **WHEN** one check finds both a revert of the merge and the issue reopened
- **THEN** the recorded signal is `reverted`

### Requirement: A result never changes a run

The system SHALL NOT use a durability result in admission, review, risk classification or merge, and SHALL NOT reopen, retry or relabel a run, its issue or its pull request because of one. A failure to read the repository SHALL leave the run `watching` and SHALL be tried again at the next check.

#### Scenario: A merged run regressed

- **WHEN** a merged run's result becomes `regressed`
- **THEN** the run stays merged, with the same controls it offered before

#### Scenario: The repository cannot be read

- **WHEN** a check fails because the repository's host did not answer
- **THEN** no result is recorded, and the run is checked again at the next check

### Requirement: Runs merged before the watch existed

The system SHALL start watching, when the capability is first deployed, the runs that merged in the 14 days before, for what is left of their 14 days and looking at signals since their merge. A run that merged earlier SHALL have no result and SHALL be shown as not watched.

#### Scenario: A merge from 5 days before the deploy

- **WHEN** the capability is deployed and a run merged 5 days ago
- **THEN** the run is watched for 9 more days, and a signal from 2 days ago counts

#### Scenario: A merge from 2 months before the deploy

- **WHEN** a run merged 2 months before the deploy
- **THEN** it has no result and counts in no durability figure

### Requirement: The breakdown shows how many merges held

The outcome breakdown and the per-period series SHALL show, for merged runs: how many are still watched, how many held, and how many regressed by each signal, with the share that held computed over the runs whose watch has ended. Runs that were never watched SHALL NOT count. A run's detail SHALL show its result, its signal and a link to the issue or commit of the signal.

#### Scenario: A group with mixed results

- **WHEN** a group has 10 merged runs: 6 held, 1 reopened, 1 followed up and 2 still watched
- **THEN** the group shows 6 of 8 held, 1 reopened, 1 follow-up and 2 watching

#### Scenario: Every merge is still watched

- **WHEN** all merged runs of a group are inside their 14 days
- **THEN** the share that held is shown as not available yet

#### Scenario: Only the factory's member reads it

- **WHEN** a user without a role in the project asks for a run's durability result
- **THEN** the answer is not found
