# Spec Delta

## Purpose

Defines when a factory run or a factory lane is "in delivery": its pull request is open and its
code has not reached the branch it is meant for. Covers how such a pull request is watched, what
is recorded about its review, and how comments on it bring work back into the factory.

## ADDED Requirements

### Requirement: A run waiting on its open pull request is in delivery

The system SHALL mark a run as in delivery when its flow stopped without a failure, its pull
request is open, and what it waits for is on that pull request: a person's merge, GitHub's
auto-merge, or comments the factory is handling. The system SHALL decide this on the server from
the stored run and SHALL send it with every run view. A run that waits for a decision in funny
(a merge approval, a failed proof, a failed review) SHALL NOT be marked as in delivery. A run
SHALL stop being in delivery when its pull request is merged or closed, or when the run is
reopened.

#### Scenario: A flow without a merge step ends with its pull request open

- **WHEN** a run's flow completes and its pull request is open
- **THEN** the run view says the run is in delivery

#### Scenario: A run held for a merge approval

- **WHEN** a run waits for a member to approve a high-risk merge
- **THEN** the run view does not say the run is in delivery

#### Scenario: The pull request is merged by a person

- **WHEN** a person merges the pull request of a run in delivery
- **THEN** the run becomes `merged` and is no longer in delivery

### Requirement: A lane is in delivery until its finish pull request merges

The system SHALL treat an active lane as in delivery when at least one of its runs has merged
into the lane's branch, or it has a finish pull request. The lane view SHALL carry its delivery
stage: `collecting` (merged runs, no finish pull request), `building` (the finish pull request is
being built), `needs_person` (building it failed), `open` (the finish pull request is open) or
`changes_requested` (its review asks for changes). A finished lane SHALL NOT be in delivery.

#### Scenario: Runs merged into a lane that has no finish pull request

- **WHEN** two runs have merged into the lane `posthog` and nobody asked to finish it
- **THEN** the lane's delivery stage is `collecting`

#### Scenario: The finish pull request is merged

- **WHEN** a person merges the finish pull request of the lane `posthog`
- **THEN** the lane is finished and is no longer in delivery

### Requirement: A run's open pull request is watched until it is merged or closed

The system SHALL keep checking the pull request of every run that is not `merged` and whose pull
request was last seen open, whatever the run's state, including `stopped`, `done` and `on_hold`.
When the pull request is found merged, the run SHALL become `merged`. When it is found closed
without a merge, the system SHALL record that and SHALL stop checking it; a run that was parked
SHALL end as it does today. The system SHALL NOT read comments on the pull request of a run a
member stopped or marked as done.

#### Scenario: A stopped run's pull request is merged outside the factory

- **WHEN** a member stops a run, and later merges its pull request on GitHub
- **THEN** the run becomes `merged`

#### Scenario: A closed pull request is not checked again

- **WHEN** the pull request of a stopped run is closed without a merge
- **THEN** the run stays `stopped` and its pull request is not read on later ticks

### Requirement: The review state of a delivery pull request is recorded

For each run in delivery and each lane with an open finish pull request, the system SHALL record
the pull request's review state: `changes_requested` when the latest review of at least one
reviewer with write access asks for changes, `approved` when at least one such reviewer approved
and none asks for changes, and `none` otherwise. The factory's own reviews SHALL NOT count. The
state SHALL be recorded whether or not the factory has pull request comments turned on, and SHALL
be sent with the run view and the lane view.

#### Scenario: A reviewer requests changes on a finish pull request

- **WHEN** a person with write access submits a "request changes" review on a lane's finish pull
  request
- **THEN** the lane's delivery stage becomes `changes_requested`

#### Scenario: The same reviewer approves later

- **WHEN** that reviewer then approves the pull request and no other reviewer asks for changes
- **THEN** the recorded review state is `approved` and the lane's delivery stage is `open`

#### Scenario: The factory's review step

- **WHEN** the factory's own review posts a verdict on a run's pull request
- **THEN** the recorded review state does not change

### Requirement: Comments on a finish pull request are answered and become lane work

When a factory has pull request comments turned on, the system SHALL record the comments and
reviews on an active lane's open finish pull request under the same author rules as for a run's
pull request (writers and listed bots, never the factory's own, each once, only those created
after the setting was turned on). A read-only triage SHALL decide what each recorded comment
needs. The system SHALL reply on the pull request from templates. For each change the triage
finds requested, the system SHALL open one issue in the repository, carrying the factory's label
and the lane's label, whose text is the triage's restatement of the change and a link to the
comment, never the comment's own text. The system SHALL NOT reopen a merged run for such a
change. The system SHALL open at most 10 such issues per finish pull request per day and SHALL
leave the remaining comments recorded and unanswered, shown on the lane, until the next day.

#### Scenario: A review with two requested changes

- **WHEN** a writer's review on the finish pull request of `posthog` asks for two separate changes
- **THEN** two issues are opened with the factory's label and the lane's label, the factory
  replies on the pull request naming both issues, and no merged run is reopened

#### Scenario: A comment that asks a question

- **WHEN** a writer asks a question that needs no code change
- **THEN** the factory replies on the pull request and opens no issue

#### Scenario: Comments are turned off

- **WHEN** the factory has pull request comments turned off and a writer reviews the finish pull
  request
- **THEN** no comment is recorded and no issue is opened, and the review state is still recorded

#### Scenario: The daily limit is reached

- **WHEN** the triage finds a requested change after 10 issues were opened for that pull request
  today
- **THEN** no issue is opened for it, and the lane shows a comment waiting

### Requirement: The finish pull request is rebuilt when its follow-up runs have merged

When every issue the system opened for a lane's finish pull request has a run that merged into
the lane, or was closed, and no run of the lane is in flight, the system SHALL rebuild the lane's
finish pull request as "Finish lane" does, updating the same pull request, and SHALL comment on
it that the requested changes are in. It SHALL do this once per set of follow-up issues. When the
rebuild needs a person, the lane's delivery stage SHALL be `needs_person`.

#### Scenario: The last follow-up run merges

- **WHEN** both follow-up issues of a finish pull request have runs merged into the lane
- **THEN** the finish pull request is updated with the lane's new commits and the factory comments
  that the requested changes are in

#### Scenario: Another run of the lane is still working

- **WHEN** the follow-up runs have merged while a different run of the lane is in flight
- **THEN** the finish pull request is not rebuilt until that run ends

### Requirement: A comment that holds the merge turns auto-merge off

When the system records a comment the factory has not acted on, on a pull request for which the
factory turned GitHub's auto-merge on, it SHALL turn auto-merge off on that pull request. When
turning it off fails, the system SHALL try again on its next look at the pull request and SHALL
show the failure on the run. When the pull request merged before auto-merge was turned off, the
run SHALL become `merged` and the system SHALL record that it merged with a comment not acted on.

#### Scenario: A comment arrives while GitHub waits for the checks

- **WHEN** the factory armed auto-merge on a run's pull request and a writer then comments on it
- **THEN** auto-merge is turned off, and the pull request is not merged until the factory has
  acted on the comment and its merge step runs again

#### Scenario: GitHub merged first

- **WHEN** the pull request merges before the factory reads the new comment
- **THEN** the run is `merged` and an activity records that it merged with a comment not acted on

### Requirement: Pull request comments are on for a new factory

A factory turned on for the first time SHALL have pull request comments turned on, counted from
that moment. A factory that existed before this requirement SHALL keep its setting. A member with
`steer` SHALL be able to turn the setting off.

#### Scenario: Enabling a factory for a new project

- **WHEN** a member enables the factory of a project that never had one
- **THEN** its pull request comments setting is on, and comments made before that moment are not
  recorded

#### Scenario: An existing factory

- **WHEN** a factory was created before this change with comments off
- **THEN** its setting is still off
