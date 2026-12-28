# git-runtime-coordination Specification

## Purpose

TBD - created by archiving change unified-git-runtime-service. Update Purpose after archive.

## Requirements

### Requirement: Runtime coordinates background Git fetches per repository

The runtime SHALL coordinate background remote fetches through a single service boundary so callers do not start duplicate background fetches for the same repository path while one is already in flight.

#### Scenario: Duplicate background fetch suppressed

- **WHEN** two background fetch requests target the same repository path while the first fetch is still running
- **THEN** the runtime schedules only one low-level Git fetch
- **AND** the second request reports that no new fetch was scheduled

#### Scenario: Background fetch allowed after completion

- **WHEN** a background fetch for a repository path has completed
- **THEN** a later background fetch request for that repository path can be scheduled if throttle rules allow it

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

### Requirement: Routes delegate Git fetch policy to the runtime service

Routes SHALL delegate remote fetch policy to the runtime Git coordination service rather than directly calling low-level Git fetch helpers for route-owned behavior.

#### Scenario: Branch route uses coordinated background fetch

- **WHEN** the project branches route refreshes remote refs in the background
- **THEN** it calls the runtime Git coordination service
- **AND** it does not call the low-level Git fetch helper directly

#### Scenario: Explicit fetch route uses coordinated fetch

- **WHEN** a project or thread explicit fetch endpoint is requested
- **THEN** the route calls the runtime Git coordination service
- **AND** the route response shape remains unchanged

### Requirement: Public Git route contracts remain stable

The runtime Git coordination change SHALL NOT alter existing public HTTP route paths, request bodies, or success response shapes.

#### Scenario: Existing clients continue to call Git routes

- **WHEN** an existing client calls a Git status, branches, or fetch endpoint
- **THEN** the endpoint accepts the same request as before
- **AND** returns the same success response shape as before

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
