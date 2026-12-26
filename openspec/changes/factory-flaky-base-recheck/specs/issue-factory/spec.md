# Spec Delta

## MODIFIED Requirements

### Requirement: A red base branch after a factory merge opens an incident

When a repository's base branch turns red within 24 hours of a factory merge, the system SHALL
open one incident for that repository and base branch. It SHALL first check the failure again when
"A red base branch is checked again before it is investigated" applies. Once the failure is
confirmed, or when it cannot be checked again, the system SHALL pause admissions of the runs whose
base branch is that branch (in every factory on the repository) with a reason naming the incident,
and run a sentinel over the factory merges since the last green base commit. Runs whose base branch
is another branch of the repository, such as another lane's (`factory-lanes`), SHALL still be
admitted. When the sentinel names a culprit merge, the system SHALL open a revert pull request for
it and notify that run's enabler; otherwise it SHALL notify every affected enabler. Revert pull
requests SHALL NOT be merged automatically. The incident SHALL close, and admissions resume, when
the base branch is green again or a member closes it. After a member closes an incident, the system
SHALL NOT open another for the same commit of that base branch.

#### Scenario: A merge breaks the base branch

- **WHEN** the base branch turns red an hour after #12 merged, its failed jobs fail again when re-run, and the sentinel names #12
- **THEN** a revert pull request for #12 is opened, #12's enabler is notified, and no factory on
  the repository admits issues for that base branch until it is green

#### Scenario: Red long after any factory merge

- **WHEN** the base branch turns red three days after the last factory merge
- **THEN** no incident is opened and nothing is re-run

#### Scenario: A red lane branch

- **WHEN** the lane branch `feature/a` turns red after a factory merge into it and the failure is confirmed
- **THEN** new `feature:a` issues wait on the incident, and `feature:b` issues and issues without a lane are still admitted

#### Scenario: A member closes the incident while the branch is still red

- **WHEN** a member closes the incident and the base branch is still red at the same commit on the next tick
- **THEN** no incident opens and the factory admits issues

#### Scenario: Another commit is red after a member's close

- **WHEN** a member closed the incident for one commit and a later factory merge leaves the base branch red at another commit
- **THEN** an incident opens for the new commit

## ADDED Requirements

### Requirement: A red base branch is checked again before it is investigated

Before it investigates a red base branch, the system SHALL re-run the failed CI jobs of the red
commit, at most once per commit, whatever the number of servers and factories on the repository.
While the answer is pending it SHALL start no sentinel and notify nobody.

The re-run SHALL use a credential that can only re-run CI jobs, and only on behalf of an enabler who
may write to the repository. The failure SHALL be handled as confirmed, without a re-run, when a
failed check is not a job the host can re-run, or when the re-run is refused.

The outcome SHALL be read from the red commit:

- every check passes: the failure was flaky, the incident closes and nothing stays paused;
- a re-run job fails again: the failure is confirmed;
- the re-run was cancelled, or gave no answer within 60 minutes: the base branch's current state
  decides. Green closes the incident, checks still running are waited for until the 60 minutes end,
  and anything else confirms the failure without another re-run.

The result of the failed run itself SHALL NOT be taken for the re-run's.

#### Scenario: A flaky test

- **WHEN** `test (client)` fails on the base branch after a factory merge and passes when re-run
- **THEN** the incident closes, no sentinel thread was started and no enabler was notified

#### Scenario: The failure is real

- **WHEN** the re-run job fails again
- **THEN** the incident pauses admissions and the sentinel starts with the failing checks of the re-run

#### Scenario: The re-run cannot start

- **WHEN** the App's installation has not accepted the permission to re-run jobs
- **THEN** the incident pauses admissions and the sentinel starts at once, as without a re-check

#### Scenario: Two servers see the red branch

- **WHEN** two server processes look at the red commit in the same tick
- **THEN** its failed jobs are re-run once

#### Scenario: The old failure is still what GitHub answers

- **WHEN** the re-run was accepted and GitHub still answers the first failure
- **THEN** the system keeps waiting and does not confirm the failure

#### Scenario: A later merge cancels the re-run

- **WHEN** the re-run is cancelled by a newer push and the base branch is red at the newer commit
- **THEN** the failure is confirmed without another re-run

### Requirement: The factory keeps working while a failure that already passed is checked

While a red base branch is checked again, the system SHALL keep admitting issues for it only when
every failed check has a passing result on the same commit from another run of the same workflow. A
check of the same name in another workflow, or a pass on another commit, SHALL NOT count. When the
passing results cannot be read, or there may be more failed checks than were read, admissions SHALL
pause until the re-check ends.

#### Scenario: The commit passed in the merge queue

- **WHEN** `test (client)` passed on the commit in the merge queue and failed after the push of the same commit
- **THEN** the factory admits queued issues while the job is re-run

#### Scenario: No earlier pass

- **WHEN** the failed check has no other result on the commit
- **THEN** admissions for that base branch wait with the reason that the base branch is being checked again

#### Scenario: Same name, another workflow

- **WHEN** `build` failed in one workflow and a `build` of another workflow passed on the commit
- **THEN** it does not count as an earlier pass and admissions wait

### Requirement: A confirmed flaky failure becomes an issue

When a re-check passes, the system SHALL open one issue in the repository for each failed test the
job's log names, up to three, or for the check when the log names none or more than three. The issue
SHALL name the test or check, the commit, and link the failed run. It SHALL be opened with access
capped by the enabler's own, carry the factory's marker, and be shown in the enabler's activities.
Names taken from a log SHALL be written so that they mention nobody and add no markup.

The system SHALL keep one issue per test and repository: a test that is flaky again SHALL add a
comment to its issue, reopening it when it is closed. The issue SHALL NOT carry the factory's labels
and SHALL NOT be sent to the factory. Failing to write the issue SHALL NOT pause the factory; it
SHALL be tried again on later ticks for 24 hours.

#### Scenario: First time

- **WHEN** the re-check passes and the log named one failed test
- **THEN** one issue naming that test is opened, with links to the commit and the failed run, and no factory run starts for it

#### Scenario: The same test is flaky again

- **WHEN** a test with an open flaky-test issue fails and passes when re-run
- **THEN** its issue gets a comment with the new run and no second issue is opened

#### Scenario: The log names no test

- **WHEN** the job failed before any test and passed when re-run
- **THEN** the issue names the check and its failed step

#### Scenario: The issue cannot be written

- **WHEN** GitHub refuses the issue
- **THEN** the factory keeps admitting issues, and the issue is tried again on a later tick
