# Spec Delta

## ADDED Requirements

### Requirement: The server says what an admitted run waits for

The system SHALL decide, from the stored run, the merge lanes' leases and the run's factory, what
an admitted factory run is waiting for, and SHALL send it with the run to the board as one of:

- waiting for the merge lane: the review of its head passed, it is at the `merge` step and queued
  for its repository's merge lane; the wait SHALL name the issue of the run holding the lane when
  the lane is held by a run;
- needs approval: it waits for a person because its change is high risk, or the review of its
  head passed at `merge` and its head is high risk with no member's approval while its factory
  merges only low-risk changes;
- merging with CI running: it is `merging` and the merge lane waits for the checks of the head it
  brought up to date with the base; the wait SHALL list the checks still pending;
- in GitHub's merge queue: it is `merging` through the merge queue; the wait SHALL carry the
  position GitHub reports, and none when GitHub reports none.

Otherwise the wait SHALL be none. The board SHALL word the wait on the run's state chip and
SHALL NOT work it out from the run's state, step or reviews; with no wait it SHALL show the
state as before. A "Needs approval" chip SHALL carry the approve action only when the run offers
it.

#### Scenario: Behind another run in the merge lane

- **WHEN** a run's review passed and it waits at `merge` while the run of issue #591 holds the
  repository's merge lane
- **THEN** its card's state chip says "Waiting for merge lane (behind #591)"

#### Scenario: High risk without an approval

- **WHEN** a run's review passed, its head is high risk and no member approved it
- **THEN** its card's state chip says "Needs approval"

#### Scenario: CI runs again after the merge lane updated the branch

- **WHEN** a merging run's merge lane brought its branch up to date and waits on the `security`
  check
- **THEN** its card's state chip says "Merging · CI running" and its tooltip names `security`

#### Scenario: In GitHub's merge queue

- **WHEN** a merging run's pull request is second in GitHub's merge queue
- **THEN** its card's state chip says "In GitHub's merge queue · #2", and without a position
  from GitHub it leaves the number out
