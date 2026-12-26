# Spec Delta

## ADDED Requirements

### Requirement: A run's contract names the kind of change

The contract triage writes SHALL be able to name the kind of change the issue asks for:
`behavior`, `tests` (only tests change) or `cleanup` (code is removed, moved or merged and
nothing a user or a caller can see changes). A contract without a kind SHALL mean `behavior`.
The implementing agent SHALL NOT be able to set or change the kind. A kind other than `behavior`
SHALL count only when the flow's `regression_proof` step on the default branch lists it in
`change_kinds`. The implementer and the reviewer SHALL be told the kind, and the reviewer SHALL
be told what the proof of that kind does not show.

#### Scenario: A flow that does not opt in

- **WHEN** triage answers `ready` with the kind `tests` and the flow lists no `change_kinds`
- **THEN** the change is proved as `behavior`

#### Scenario: A contract stored before this change

- **WHEN** a run's stored contract names no kind
- **THEN** the change is proved as `behavior`

### Requirement: The server checks the kind against the change

For each head commit the system SHALL check the contract's kind against the pull request's file
list, without an agent. `tests` SHALL hold only when the list was read whole, every changed file
matches a proof rule or a support glob, at least one matches a proof rule, and the
weakened-tests check found nothing. `cleanup` SHALL hold only when the list was read whole, every
changed code file that adds lines has a readable diff, the weakened-tests check found nothing, and the change
adds no lint or type-check suppression and does not change their configuration. A kind that does
not hold SHALL be treated as `behavior`, and the proof's finding SHALL say why. A kind SHALL NOT
lower the risk class of a change or replace its review or its checks.

#### Scenario: A change to tests that also touches code

- **WHEN** the contract says `tests` and the pull request changes a test and `src/a.ts`
- **THEN** the change is proved as `behavior`, and a failing proof's finding names `src/a.ts`

#### Scenario: A test is skipped

- **WHEN** the contract says `tests` and the pull request adds a `.skip`
- **THEN** the change is proved as `behavior` and is high risk

### Requirement: The proof depends on the kind of change

For a change whose kind holds, the `regression_proof` step SHALL do the following in place of
running the tests on the base commit. For `tests`, it SHALL run the changed test files five times
on the head commit and require every run to pass. For `cleanup`, it SHALL run the changed test
files twice on the head commit, or give the verdict `skipped`, which allows a merge, when no test
file changed. The stored proof and its check on the commit SHALL name the kind, and SHALL NOT say
that the tests catch a bug. A proof SHALL be reused only for the kind it was made for.

#### Scenario: A correct change to a flaky test

- **WHEN** the contract says `tests`, only a test file changed, and it passes five times
- **THEN** the verdict is `pass`, no base checkout is made, and the run continues to its checks

#### Scenario: A test that is still flaky

- **WHEN** the changed test fails on its fourth run
- **THEN** the verdict is `fail` with the finding that the tests are flaky, and the finding goes to
  the implementer

#### Scenario: An unused export is removed

- **WHEN** the contract says `cleanup` and the pull request changes no test file
- **THEN** the verdict is `skipped`, it allows a merge, and no regression test is asked for

### Requirement: A proof that cannot pass is not attempted

When a change is proved as `behavior` and it only adds or edits files the proof would copy
onto the base commit, a test among them, the system SHALL NOT run the proof or send the change back to the implementer.
The run SHALL wait for a person with a reason that says that only tests changed.

#### Scenario: Only tests changed for a bug

- **WHEN** the contract says `behavior` and the pull request changes only test files
- **THEN** no proof runs, the implementer gets no follow-up, and the run waits for a person

### Requirement: A member corrects the kind of a run

A member with `steer` on the project SHALL be able to set the kind of a run that has not ended
and is not merging, and it SHALL take the place of triage's. The system SHALL record who set it and SHALL check it
against the change like triage's. A run that waits on its proof SHALL then prove its head again.
No agent tool SHALL offer this.

#### Scenario: A run stopped for an impossible proof

- **WHEN** a member sets `tests` on a run whose pull request only fixes a test
- **THEN** the tests run five times on the head, and the run continues when they pass

#### Scenario: A member's kind the change does not support

- **WHEN** a member sets `tests` on a run whose pull request changes code
- **THEN** the change is still proved as `behavior`
