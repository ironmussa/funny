## ADDED Requirements

### Requirement: A changed place waits for approval

When `runs_in` of an automation that is on changes in the repository, in either direction, the system SHALL start no run, scheduled or manual, until the member who has it on approves it. The member SHALL be shown the old and the new place. An approval given before `runs_in` existed SHALL count as one for a worktree.

#### Scenario: From worktree to sandbox

- **WHEN** a merge adds `runs_in: sandbox` to an automation that is on
- **THEN** no run and no machine starts until its owner approves it

#### Scenario: From sandbox to worktree

- **WHEN** a merge removes `runs_in: sandbox`
- **THEN** its command does not run on the owner's machine until they approve it

#### Scenario: Update of funny

- **WHEN** funny is updated and an approved automation has no `runs_in`
- **THEN** it goes on running without a new approval

## MODIFIED Requirements

### Requirement: A changed check command waits for approval

When the check command of an automation that is on changes in the repository, the system SHALL start no run, scheduled or manual, until the member who has it on approves the new command. A change of any other field SHALL apply without approval, except `runs_in` (see "A changed place waits for approval").

#### Scenario: The command changes

- **WHEN** a merged change replaces the check command
- **THEN** no run starts, and its owner is shown the old and the new command to approve

#### Scenario: The prompt changes

- **WHEN** a merged change replaces only the prompt
- **THEN** the next run uses it
