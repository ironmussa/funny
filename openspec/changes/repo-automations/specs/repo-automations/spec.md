## Purpose

Lets a team keep its automations in the repository, reviewed and tracked like code, while each one runs only when a member turns it on.

## ADDED Requirements

### Requirement: Files on the default branch define automations

The system SHALL offer one automation for each valid file in `.funny/automations/` on the repository's default branch, and SHALL ignore those files on any other branch. The file SHALL be the only place where its definition changes.

#### Scenario: File in an agent's branch

- **WHEN** a branch adds a file and is not merged
- **THEN** no automation appears

#### Scenario: Editing in funny

- **WHEN** a member opens an automation defined in the repository
- **THEN** its fields cannot be edited, it links to its file, and it can be duplicated as an independent automation

### Requirement: Definitions stay synchronized

A change on the default branch SHALL be reflected within 20 minutes, also when no runner is connected, and a member SHALL be able to ask for it at once. A changed file SHALL update the automation. A removed file SHALL turn it off and keep its history. A file that is not valid SHALL keep the last valid definition in force and show the error.

#### Scenario: Merge on GitHub while every runner is off

- **WHEN** a pull request that adds a file is merged and no runner is connected
- **THEN** the automation is offered within 20 minutes

#### Scenario: New schedule

- **WHEN** a merged change moves the schedule of an automation that is on
- **THEN** its next run follows the new schedule and the owner's activities say what changed

#### Scenario: Broken file

- **WHEN** a merged change makes the file invalid
- **THEN** the automation keeps running with its last valid definition and shows the error

#### Scenario: Removed file

- **WHEN** the file is removed
- **THEN** no further run starts and the earlier runs stay visible

### Requirement: An automation keeps its identity and shows its version

Each file SHALL carry an `id` that identifies its automation. Renaming the file or changing any other field SHALL keep the same automation. The system SHALL recognize a new version from the content of the file and of every file it uses, its skill included, and SHALL record in each run the version it used. All the instructions of a run SHALL come from that one version.

#### Scenario: Only the skill changes

- **WHEN** a merged change edits a file of the skill an automation uses, and not the automation's file
- **THEN** the automation has a new version, and its next run follows the new skill

#### Scenario: The file is renamed

- **WHEN** a merged change renames the file and keeps its `id`
- **THEN** it is the same automation, still on, with its findings and history

#### Scenario: An unrelated commit

- **WHEN** a commit reaches the default branch and touches neither the file nor what it uses
- **THEN** the version does not change

#### Scenario: Another version in the member's checkout

- **WHEN** a run starts while the member's checkout has an edited copy of the skill
- **THEN** the run follows the skill of the default branch

#### Scenario: Merge during a run

- **WHEN** a new version is merged while a run is in progress
- **THEN** that run ends with the version it started with, and the next one uses the new version

#### Scenario: Repeated id

- **WHEN** two files have the same `id`
- **THEN** both show the error and neither replaces the definition in force

### Requirement: An automation of the repository runs only after a member turns it on

A new definition SHALL be off. A member who may start threads in the project SHALL be able to turn it on after seeing its command, schedule and prompt; it SHALL then run on that member's runner, as that member. At most one member SHALL have it on, and the others SHALL see who. A member who manages the project SHALL be able to turn it off.

#### Scenario: New file

- **WHEN** a file reaches the default branch
- **THEN** its automation is listed as off and nothing runs

#### Scenario: One that is on is listed once

- **WHEN** a member looks at the automations of a project where they have one of the repository on
- **THEN** it is only in the repository's list, with its last run, its history and running it now

#### Scenario: The automations of every project

- **WHEN** a member looks at the automations of all their projects
- **THEN** each project also lists the ones its repository defines, on or off, and the list can be narrowed to the ones that are on or off

#### Scenario: Two members turn it on

- **WHEN** a second member tries to turn on an automation that is already on
- **THEN** it is refused and names the member who has it on

#### Scenario: The member leaves the project

- **WHEN** the member who has it on loses access to the project
- **THEN** it is turned off, and another member can turn it on without its handled findings being new again

### Requirement: A changed check command waits for approval

When the check command of an automation that is on changes in the repository, the system SHALL start no run, scheduled or manual, until the member who has it on approves the new command. A change of any other field SHALL apply without approval.

#### Scenario: The command changes

- **WHEN** a merged change replaces the check command
- **THEN** no run starts, and its owner is shown the old and the new command to approve

#### Scenario: The prompt changes

- **WHEN** a merged change replaces only the prompt
- **THEN** the next run uses it

### Requirement: An automation can be saved to the repository

A member SHALL be able to save their own automation as a file through a pull request. It SHALL keep running unchanged until the file reaches the default branch, and then SHALL be the repository's automation, with its owner and history, and not a second one.

#### Scenario: The pull request is merged

- **WHEN** the pull request that saves an automation is merged
- **THEN** the list has one automation, defined in the repository, with the earlier runs

#### Scenario: The pull request is closed

- **WHEN** the pull request is closed without merging
- **THEN** the automation stays as it was
