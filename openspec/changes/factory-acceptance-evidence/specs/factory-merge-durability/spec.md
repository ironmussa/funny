# Spec Delta

## MODIFIED Requirements

### Requirement: A merged run is watched for 14 days

The system SHALL watch every run that merges for 14 days from its merge, and SHALL record for it exactly one result: `watching` while the 14 days run, then `held` when they end with no signal, or `regressed` at the first signal. A `regressed` result SHALL be final. A `held` result SHALL change only when a member marks a mention as a regression. The system SHALL check a watched run at least once an hour and once after its 14 days end.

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
- `follow_up`: an issue, not a pull request, was opened, references the run's issue or its pull request, and a member marked it as a regression.

When several signals are present at one check, the system SHALL record the first of `reverted`, `reopened`, `follow_up`.

#### Scenario: The issue is reopened

- **WHEN** a run merged and closed issue 33, and issue 33 is reopened 2 days later
- **THEN** the run's result is `regressed` with signal `reopened`

#### Scenario: The merge is reverted

- **WHEN** a commit whose message says it reverts the run's merge commit lands on the branch the run merged into
- **THEN** the run's result is `regressed` with signal `reverted` and that commit

#### Scenario: A follow-up issue

- **WHEN** a new issue that mentions the run's pull request is opened 5 days after the merge and a member marks it as a regression
- **THEN** the run's result is `regressed` with signal `follow_up` and that issue's number

#### Scenario: A pull request mentions the issue

- **WHEN** a pull request, not an issue, mentions the run's issue after the merge
- **THEN** it is not a signal

#### Scenario: A reference from before the merge

- **WHEN** an issue opened before the merge mentions the run's issue
- **THEN** it is not a signal

#### Scenario: A run without an issue

- **WHEN** a run started by a trigger, with no issue, merges
- **THEN** it is watched for `reverted` and for mentions of its pull request only

#### Scenario: Revert and reopen at the same check

- **WHEN** one check finds both a revert of the merge and the issue reopened
- **THEN** the recorded signal is `reverted`

## ADDED Requirements

### Requirement: A mention waits for a member's answer

The system SHALL list on a merged run each issue opened inside its 14 days that references its issue or its pull request, as a mention with no answer. A mention SHALL NOT change the run's result by itself. A member who may steer the project SHALL be able to mark it, once, as a regression or as unrelated. The outcome breakdown SHALL show the number of mentions without an answer apart from the merges that held and regressed.

#### Scenario: An issue only names the pull request

- **WHEN** a new issue cites a merged run's pull request as an example of something else
- **THEN** the run stays `watching` with one mention without an answer

#### Scenario: Marked as unrelated

- **WHEN** a member marks a mention as unrelated
- **THEN** the run's result does not change and later checks do not list that issue again

#### Scenario: Marked after the 14 days

- **WHEN** a run's result is `held` and a member marks one of its mentions as a regression
- **THEN** the result becomes `regressed` with signal `follow_up` and that issue's number

#### Scenario: Results recorded by the earlier rule

- **WHEN** this capability is deployed and a run is `regressed` only because an issue referenced it
- **THEN** that issue becomes a mention without an answer, and the run is `watching`, or `held` if its 14 days ended
