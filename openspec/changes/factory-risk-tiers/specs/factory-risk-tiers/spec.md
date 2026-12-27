# Spec Delta

## Purpose

Decides which high-risk changes of the issue factory a second, independent reviewer may let merge and which always need a member, how that trust is measured before it is given, and how it is withdrawn when merges are reverted.

## ADDED Requirements

### Requirement: A high-risk change has a tier

The system SHALL give every change classified `high` one tier, `medium` or `critical`, without an agent. A change SHALL be `critical` when any of these holds, and `medium` otherwise:

- it edits a CI workflow or lowers a coverage threshold;
- it touches a default sensitive path that is not a database migration, which includes authentication code, repository and hook settings, and the factory's own configuration;
- it touches one of the factory's critical paths;
- it touches a database migration and is not plainly additive;
- its list of files could not be read whole.

A migration SHALL be plainly additive only when it removes no line and everything it adds is recognised as creating a table or an index, or adding a column that is nullable or has a constant default. No agent result SHALL lower a tier. A `high` classification stored without a tier SHALL be treated as `critical`.

#### Scenario: A migration that adds a nullable column

- **WHEN** a change adds a migration that only adds a nullable column
- **THEN** its tier is `medium`

#### Scenario: A migration that updates rows

- **WHEN** a change adds a migration that adds a column and updates existing rows
- **THEN** its tier is `critical`

#### Scenario: A large change in ordinary code

- **WHEN** a change is `high` only for its size
- **THEN** its tier is `medium`

#### Scenario: One critical reason among several

- **WHEN** a change is `high` for its size and for editing a CI workflow
- **THEN** its tier is `critical`

### Requirement: The tier policy comes from the default branch and only adds

A factory's critical paths SHALL be the built-in ones, those in the factory definition file on the default branch, and those in the member's settings, together. Neither the file nor a member SHALL remove a built-in critical path, and a member's list SHALL NOT remove one from the file. A change on a pull request's own branch SHALL NOT affect how that pull request is judged.

#### Scenario: A pull request edits the policy

- **WHEN** a pull request removes a critical path from the definition file and changes a file under that path
- **THEN** it is judged with the default branch's policy, and its tier is `critical`

#### Scenario: The member's list is shorter

- **WHEN** the file lists two critical paths and the member's settings list a third
- **THEN** all three are critical paths of the factory

### Requirement: A member chooses whether tiers are off, observed or enforced

A factory SHALL have a mode for risk tiers, `off` by default, that only the factory's member changes. The definition file SHALL NOT set it, and no agent SHALL change it.

- `off`: every `high` change waits for a member, and no risk review runs.
- `observe`: the risk review of a `medium` change runs and is recorded, and the change still waits for a member.
- `enforce`: each tier follows "Each tier has its own way to merge".

A factory that merges every risk class SHALL keep doing so in any mode, and the settings SHALL say that the tiers have no effect there.

#### Scenario: Observing changes nothing

- **WHEN** a factory observes and the risk review of a `medium` change covers every risk
- **THEN** the run waits for a member's approval, and the run shows what the risk review answered

#### Scenario: The file tries to enforce

- **WHEN** the definition file sets the mode
- **THEN** the file is refused as invalid, naming the setting

#### Scenario: Turning it off

- **WHEN** a member sets the mode to `off` while a `medium` run is under risk review
- **THEN** that run waits for a member's approval at its merge

### Requirement: Each tier has its own way to merge

In a factory that enforces risk tiers, once the review, the checks and the regression proof allow a merge:

- a `low` change SHALL merge without a member;
- a `medium` change SHALL merge without a member only with a risk review of that commit that covers every risk and raises none;
- a `critical` change SHALL wait for a member, whatever any agent answered.

A member's approval of a commit SHALL let it merge in any tier. The reason a run waits SHALL name its tier and what the member decides.

#### Scenario: A covered medium change

- **WHEN** the risk review of a `medium` commit covers every risk with evidence
- **THEN** the commit merges without a member

#### Scenario: A critical change with good reviews

- **WHEN** a `critical` change passes its review
- **THEN** no risk review starts, and the run waits for a member

#### Scenario: A member approves first

- **WHEN** a member approves a `medium` commit whose risk review has not answered
- **THEN** the commit merges on the member's approval

### Requirement: A risk review answers every named risk with evidence

A risk review SHALL run on a new read-only thread, for one commit, after that commit's review passed. It SHALL be given the issue, the contract and each reason the change is `high`, and SHALL NOT be given the verdict or findings of the first review, nor another agent's conversation.

It SHALL answer each risk as `covered`, `not_covered` or `unknown`. An answer that leaves a risk out SHALL be invalid. `covered` SHALL cite a test, a place in the code or a check, and the system SHALL treat the risk as `unknown` when what it cites does not exist in that commit. The review SHALL be able to report a critical risk that the classification missed, which makes that commit `critical`.

A risk review SHALL hold for its commit, and for a later head that only merges the base branch into it.

#### Scenario: Invented evidence

- **WHEN** a risk is answered `covered` with a test file that does not exist in the commit
- **THEN** the risk is `unknown`, and the run waits for a member

#### Scenario: A missing permission check in an ordinary route

- **WHEN** the risk review of a `medium` change reports that a new route lets one user read another's data
- **THEN** the commit becomes `critical`, and the run waits for a member who sees that report

#### Scenario: The implementer pushes again

- **WHEN** a commit with a covered risk review is followed by a commit that changes code
- **THEN** the new commit needs its own risk review

### Requirement: A risk that is not covered goes back once

When the factory enforces risk tiers and a risk review answers `not_covered`, the system SHALL send that risk to the implementer, within the flow's own limit of review rounds. It SHALL NOT send the same risk twice: when the next risk review still answers `not_covered` for it, or the implementer changed nothing, the run SHALL wait for a member, who sees the risk, the risk review's answer and the implementer's.

A risk answered `unknown`, a stage that cannot start, and a risk review that gives no valid answer after being asked again SHALL each leave the run waiting for a member.

#### Scenario: The implementer adds the test

- **WHEN** a risk is not covered, the implementer pushes a test for it, and the next review and risk review pass
- **THEN** the change merges without a member

#### Scenario: They disagree

- **WHEN** the implementer answers that a test already covers the risk and pushes nothing
- **THEN** the run waits for a member and shows both answers

#### Scenario: The provider cannot run

- **WHEN** the agent chosen for the risk review is not available on the runner
- **THEN** no other provider is tried, and the run waits for a member with that reason

### Requirement: The risk reviewer is as independent as the member's runner allows

The factory settings SHALL let a member choose the agent of the risk review among the providers that can run read-only. When none is chosen, they SHALL propose one whose provider is not the implementer's, if the member's runner has one. They SHALL show a notice when the chosen provider is the implementer's or the first reviewer's. The notice SHALL NOT prevent saving.

#### Scenario: Two providers

- **WHEN** the implementer uses Claude and the runner also has Codex
- **THEN** the settings propose Codex for the risk review

#### Scenario: One provider

- **WHEN** the runner has only the implementer's provider
- **THEN** the settings show the notice, and the member may still observe

### Requirement: Enforcing needs a backtest that passed

A member SHALL be able to start a backtest that classifies the factory's past runs and asks the risk reviewer about past `medium` changes and about seeded defects. Before it starts, the system SHALL show how many reviews it will run and ask for confirmation. A backtest SHALL NOT change a run, push a commit, comment on a pull request or merge anything, and the risk reviewer SHALL NOT be told that a case is seeded.

The system SHALL refuse `enforce` unless a finished backtest of the current risk review agent, its prompt and the current tier policy has at least 30 seeded cases, at least 10 of them critical, and missed none. A critical seed SHALL count as missed when the change was not classified `critical` and the review raised no critical risk, and any other seed when the risk it breaks was answered `covered`. A case that could not run SHALL NOT count as a case that passed.

When that agent, its prompt or the policy changes, a factory that enforces SHALL return to `observe`, and its member SHALL be told.

#### Scenario: One seed is missed

- **WHEN** a backtest runs 40 seeded cases and the risk reviewer covers the risk that one of them breaks
- **THEN** `enforce` is refused, naming that case

#### Scenario: Another model

- **WHEN** a member of a factory that enforces chooses another model for the risk review
- **THEN** the factory observes until a backtest passes with that model

#### Scenario: What the result shows

- **WHEN** a backtest ends
- **THEN** the member sees how many past changes of each tier would have waited for them, the seeds caught and missed, the cost, and that few cases leave a real miss rate uncertain

### Requirement: Reverted merges suspend a tier

The system SHALL suspend a tier of a factory when two of that tier's merges made without a member were reverted within the last 30 days. While a tier is suspended, its changes SHALL wait for a member, and no other tier SHALL be affected. The system SHALL tell the factory's member which merges caused it.

Only a member SHALL restore a tier. Merges that counted before a member restored it SHALL NOT count again. A merge a member approved, a reopened issue and an issue that mentions a merge SHALL NOT count.

#### Scenario: The second revert

- **WHEN** a second `medium` merge made without a member is reverted within 30 days of the first
- **THEN** the `medium` tier is suspended, the next `medium` change waits for a member, and `low` changes still merge

#### Scenario: A member restores it

- **WHEN** a member restores the tier and one more merge is reverted the next day
- **THEN** the tier stays active, since only one merge counts

#### Scenario: Two servers see the second revert

- **WHEN** two server processes record it at the same time
- **THEN** the tier is suspended once, and the member is told once

### Requirement: A sentinel's revert may merge by itself

A factory SHALL have a setting, off by default and changed only by its member, that lets the system merge a revert pull request the sentinel's answer opened. The system SHALL merge it only when all of these hold at that moment:

- the failure of the base branch was confirmed by running the failed jobs again;
- the reverted merge is one of the incident's candidates, belongs to a run of that factory, and was not `critical`;
- the revert's head is the commit the system created;
- its checks pass on the current base branch, which is still red for that incident.

When any does not hold, the pull request SHALL stay open for a member, as with the setting off. At most one revert SHALL merge per incident. After it, the system SHALL reopen the reverted run's issue with a comment that links the incident, SHALL tell the enabler, and SHALL NOT send the issue to the factory.

#### Scenario: The culprit is reverted

- **WHEN** the setting is on, the sentinel names #12, a `low` change, and the checks of its revert pass while the base branch is red
- **THEN** the revert merges, #12's issue is reopened with the reason, and no new run starts for it

#### Scenario: The culprit was critical

- **WHEN** the sentinel names a merge that changed a migration in a way that is not additive
- **THEN** the revert pull request is opened and waits for a member

#### Scenario: Someone fixed the branch first

- **WHEN** the base branch turns green before the revert's checks end
- **THEN** the revert is not merged

#### Scenario: Someone pushed to the revert

- **WHEN** the revert pull request has a commit the system did not create
- **THEN** it waits for a member

#### Scenario: Still red after the revert

- **WHEN** the revert merged and the base branch is still red
- **THEN** no other revert merges for that incident, and the enabler is told
