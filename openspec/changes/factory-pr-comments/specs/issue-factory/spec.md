# Spec Delta

## ADDED Requirements

### Requirement: Pull request comments are read when the factory is opted in

When a factory has pull request comments turned on, the system SHALL record, for each of its runs
whose pull request is open, every new review with a body or a "request changes" state, inline
review comment, and conversation comment on that pull request that was created after the setting
was turned on. It SHALL record a comment only when its author has write, maintain or admin
access to the repository, or is a bot the factory lists. It SHALL NOT record a comment the
factory posted. Each comment SHALL be recorded once. A factory without the setting SHALL record
nothing.

#### Scenario: A reviewer with write access asks for a change

- **WHEN** a person with write access leaves an inline comment on a factory pull request after
  the setting was turned on
- **THEN** the comment is recorded on the run as pending

#### Scenario: A comment from someone without write access

- **WHEN** a user with read access only comments on the pull request
- **THEN** nothing is recorded and the factory does not reply

#### Scenario: The factory's own review

- **WHEN** the factory's review step posts its verdict on the pull request
- **THEN** that review is not recorded

### Requirement: Comments hold the merge

A `merge` step SHALL NOT merge a run that has a recorded comment the factory has not acted on.
It SHALL park the run in `waiting_human` with the reason `pull request comments`. When the run's
pull request is merged or closed, its comments not yet acted on SHALL be dropped.

#### Scenario: A comment arrives while the checks run

- **WHEN** a reviewer comments while the run waits for CI, and the run then reaches `merge`
- **THEN** the run parks in `waiting_human` with the reason `pull request comments` and is not
  merged

### Requirement: A read-only triage decides what each comment needs

For a run in `waiting_human` with recorded pending comments, the system SHALL start a read-only
agent on a new thread, as the factory's enabler. The agent SHALL receive the comments as a role
input file, never in its prompt. It SHALL answer, for every comment, `change`, `answer`,
`decline`, `clarify` or `no_action`. A result that leaves out a comment SHALL be invalid. For
`answer`, `decline` and `clarify`, the server SHALL post the agent's reply on the pull request
from a fixed template, at most 1,000 characters, with mentions and links removed. An inline
comment SHALL be answered in its own thread. `no_action` SHALL post nothing. A triage without a
valid result SHALL be tried once more. After that, its comments SHALL fail and the member SHALL
be notified.

#### Scenario: A question

- **WHEN** a reviewer asks why a function was renamed and triage answers `answer`
- **THEN** the factory replies in that comment's thread with triage's answer, and no agent
  changes the code

#### Scenario: A request the factory declines

- **WHEN** triage answers `decline` for a request outside the issue
- **THEN** the factory replies with why, and the run stays in `waiting_human`

### Requirement: Requested changes go to the implementer and the run goes on

When triage answers `change` for at least one comment, the system SHALL send one follow-up to the
run's implementing thread listing the changes as triage wrote them, never a comment's text. When
that turn completes and the pull request's head moved, the system SHALL reply to each of those
comments naming the new commit and SHALL reopen the run with its threads to replay, so the steps
after the implementer run again on the new commit. When the turn completes without a new commit,
or the thread fails, the comments SHALL fail, the member SHALL be notified, and the run SHALL stay
in `waiting_human`. A run SHALL get at most three rounds of changes. After that, a `change` SHALL
be answered with a fixed reply that a person must take over.

#### Scenario: A change is made and checked again

- **WHEN** triage answers `change` for an inline comment and the implementer pushes commit B
- **THEN** the comment gets a reply naming B, the run goes back in flight, and its proof, checks
  and review run on B

#### Scenario: The implementer pushes nothing

- **WHEN** the implementer's turn completes and the head is the commit it was before
- **THEN** the comments fail, the member is notified, and the run stays in `waiting_human`

#### Scenario: Rounds run out

- **WHEN** a fourth round of changes is asked on the same run
- **THEN** the factory replies that a person must take over, and nothing is sent to the
  implementer
