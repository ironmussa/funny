# Spec Delta

## ADDED Requirements

### Requirement: The server says what an admitted run waits for

The system SHALL decide, from the stored run, the merge lanes' leases and the run's factory, what
an admitted factory run is waiting for, and SHALL send it with the run to the board as one of:

- waiting for the run it is stacked on: its checks passed, and it waits at the end of `ci` for
  that run to merge; the wait SHALL name that run's issue, and the board SHALL show the run as
  waiting, not as moving or with CI running;
- waiting for the merge lane: the review of its head passed, it is at the `merge` step and queued
  for its repository's merge lane; the wait SHALL name the issue of the run holding the lane when
  the lane is held by a run;
- needs approval: it waits for a person because its change is high risk, or the review of its
  head passed at `merge`, its head is high risk, no member's approval covers it (an approval of
  another commit counts as missing only once the merge gate found it does not cover the head),
  and the auto-merge policy its flow runs with (its factory's setting with `.funny/factory.yaml`
  applied, recorded on the run) merges only low-risk changes; while such a run is still queued for the merge
  lane, the wait SHALL say so and name the lane's holder as above;
- merging with CI running: it is `merging` and the merge step waits for the pull request's
  checks, of a head the merge lane brought up to date with the base or that GitHub reported still
  running at the merge; the wait SHALL list the checks still pending;
- in GitHub's merge queue: it is `merging` through the merge queue; the wait SHALL carry the
  position GitHub reports, and none when GitHub reports none.

A run queued for the merge lane again SHALL show the lane wait, never what an earlier visit of
`merge` recorded. Single-run answers (a control's response) SHALL carry the same wait as the run
lists.

Otherwise the wait SHALL be none. The board SHALL word the wait on the run's state chip and
SHALL NOT work it out from the run's state, step or reviews; with no wait it SHALL show the
state as before. A "Needs approval" chip SHALL carry the approve action only when the run offers
it: once it is held for the approval.

#### Scenario: Stacked on a run that has not merged

- **WHEN** a run stacked on the run of issue #772 has all its checks passed and #772 is open
- **THEN** its card says "Waiting for #772 to merge" and nothing on it pulses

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
