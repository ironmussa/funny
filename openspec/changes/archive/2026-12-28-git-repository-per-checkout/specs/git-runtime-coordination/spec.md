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

A notice that a working tree changed SHALL name each checkout concerned and what changed in it, whenever the runtime can tell which folders those are. When it cannot (the refs of a repository moved, which may concern any of its checkouts), the notice SHALL name no checkout, rather than some of them. A notice SHALL be sent only to users who may see what it is about.

#### Scenario: Edit in a worktree

- **WHEN** a file changes in the worktree of an open thread
- **THEN** one notice names that checkout and its uncommitted changes
- **AND** no other checkout of the project is reported as changed

#### Scenario: A background fetch moves the refs

- **WHEN** a background fetch moves a remote ref of a project
- **THEN** the notice names the project or the thread, and no checkout

## MODIFIED Requirements

### Requirement: Runtime owns fetch cache invalidation

After a coordinated fetch, the runtime SHALL invalidate what it keeps about the fetched folder, so the next question about that folder is answered from a new read. A background fetch that moved no remote ref SHALL invalidate nothing.

#### Scenario: Explicit fetch

- **WHEN** a project or thread fetch the user asked for succeeds
- **THEN** the runtime invalidates what it keeps about the fetched folder

#### Scenario: Background fetch that moves a remote ref

- **WHEN** a background fetch succeeds and a remote-tracking ref of the repository changed, or the refs could not be read
- **THEN** the runtime invalidates what it keeps about the project's folder

#### Scenario: Background fetch with nothing new

- **WHEN** a background fetch succeeds and no remote-tracking ref changed
- **THEN** the runtime keeps what it had about the project's folder
- **AND** no notice is sent
