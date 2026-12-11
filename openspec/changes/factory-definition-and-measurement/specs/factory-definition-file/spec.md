# Spec Delta

## Purpose

Lets a repository declare its factory's team-wide defaults in a reviewed file, `.funny/factory.yaml`, while each member keeps the last word on their own factory.

## ADDED Requirements

### Requirement: The factory reads its defaults from the default branch

The system SHALL read `.funny/factory.yaml` from the repository's default branch, at the same commit as the run's flow, and use its values as the factory's defaults. A repository without the file SHALL behave as before.

#### Scenario: The file sets the concurrency

- **WHEN** the file declares `max_concurrent: 4` and the member never set that value
- **THEN** the factory admits up to 4 runs at once

#### Scenario: No file

- **WHEN** the default branch has no `.funny/factory.yaml`
- **THEN** the factory uses the member's stored settings and the built-in defaults

#### Scenario: The file exists only on another branch

- **WHEN** a pull request adds the file and is not merged
- **THEN** no factory uses the file's values

### Requirement: A member's explicit setting overrides the file

For every key the file may hold, the system SHALL use the member's value when the member set one, otherwise the file's value, otherwise the built-in default. The settings screen SHALL show, for each value, whether it comes from the member, the repository or the default, and SHALL offer to drop the member's value.

#### Scenario: Member and file disagree

- **WHEN** the file declares `auto_merge: all` and the member set `low_risk`
- **THEN** the factory merges only low-risk changes by itself, and the settings screen shows the value as the member's

#### Scenario: The member drops an override

- **WHEN** the member chooses to use the repository's value for a setting
- **THEN** the factory uses the file's value from the next run it admits

#### Scenario: Existing factories on the day the capability ships

- **WHEN** a factory existed before this capability and a file is added later
- **THEN** every setting the factory had that differed from the built-in default keeps its value

### Requirement: Member-only switches cannot come from the file

The system SHALL refuse a file that declares whether the factory is on, its admission mode, or pull request comments.

#### Scenario: The file tries to turn the factory on

- **WHEN** the file declares `enabled: true`
- **THEN** the file is invalid, and no factory is turned on by it

### Requirement: An invalid file stops new admissions and is reported

The system SHALL validate the file against a strict schema, ignoring only keys that start with `x-`. While the file is invalid, the factory SHALL admit no new run, SHALL show the validation errors in its settings and as the reason it is blocked, and SHALL let runs already started continue with the settings they recorded.

#### Scenario: Unknown key

- **WHEN** the file contains a key the schema does not know and that does not start with `x-`
- **THEN** the factory is blocked with a message naming the key, and admits nothing until the file is fixed or removed

#### Scenario: Extension key

- **WHEN** the file contains `x-team: platform`
- **THEN** the file is valid and the key has no effect

#### Scenario: A run in flight when the file breaks

- **WHEN** a run is implementing and a commit makes the file invalid
- **THEN** the run continues to its end under the settings it started with

### Requirement: A run records the commit of the definition it used

The system SHALL record on each run the default-branch commit its definition file was read at, or that it used none.

#### Scenario: Reading a run's detail

- **WHEN** a member opens a run that used a definition file
- **THEN** the detail names the commit the file was read at
