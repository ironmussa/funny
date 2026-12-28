# Spec Delta

## ADDED Requirements

### Requirement: Runtime scans a working tree once for concurrent questions

The runtime SHALL answer concurrent questions about the same working tree (status, uncommitted lines, changed files) from one scan. A question that arrives after a Git write made through funny in that working tree SHALL NOT be answered from a scan started before the write.

#### Scenario: Status and uncommitted lines together

- **WHEN** a thread's status and the uncommitted lines of its folder are requested while neither has a fresh answer
- **THEN** the folder is scanned once
- **AND** both answers report the same uncommitted changes

#### Scenario: Write during a scan

- **WHEN** files are staged through funny while a scan of the same folder is running, and the status is requested after
- **THEN** the answer comes from a scan started after the staging

#### Scenario: Different folders

- **WHEN** two worktrees of one repository are asked for at the same time
- **THEN** each is scanned on its own, and a slow one does not hold the other's answer

### Requirement: Runtime names the checkout that changed

A notice that a working tree or its refs changed SHALL name each checkout concerned and what changed in it. It SHALL be sent only to users who may see that checkout, and SHALL keep the fields that earlier clients read.

#### Scenario: Edit in a worktree

- **WHEN** a file changes in the worktree of an open thread
- **THEN** one notice names that checkout and its uncommitted changes
- **AND** no other checkout of the project is reported as changed

#### Scenario: Earlier client

- **WHEN** a client that does not know the checkout field receives the notice
- **THEN** it refreshes as it did before this change
