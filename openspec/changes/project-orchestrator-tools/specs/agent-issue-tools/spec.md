# Spec Delta

## Purpose

Lets a thread's agent work with the issues of its project's repository as the
thread's owner: see them, open one, and keep their text, labels, blockers and
state in order. It is what an orchestrator thread, which runs no command, uses
to turn a finding into a ticket.

## ADDED Requirements

### Requirement: An agent lists the repository's issues

The system SHALL let a thread's agent list the issues of its project's
repository: number, title, state, labels, assignees, last update, the open
issues that block each one where the tracker has dependencies, and whether the
owner's factory has a run for it and that run's state. The listing SHALL accept
filters by state and label, exclude pull requests, and be bounded per call with
a way to ask for the next page.

#### Scenario: Open issues with their factory state

- **WHEN** an agent lists the open issues of a project where issue 12 has a run waiting for a person and issue 15 has no run
- **THEN** both issues are listed, issue 12 with its run's id and state, issue 15 marked as not in the factory

#### Scenario: Blocked issue

- **WHEN** issue 13 is blocked by open issue 10
- **THEN** the listing shows issue 10 as an open blocker of issue 13

#### Scenario: Tracker without dependencies

- **WHEN** the project's tracker has no dependencies between issues
- **THEN** the listing succeeds and says blockers are not available, instead of showing every issue as unblocked

### Requirement: An agent reads one issue

The system SHALL let a thread's agent read one issue's title, body and comments.
The system SHALL return only the text written by accounts with write access to
the repository and by the factory itself, SHALL say how many other comments it
left out, and SHALL mark all returned text as data written outside funny.

#### Scenario: Comment from an outsider

- **WHEN** an agent reads an issue with one comment from a collaborator and two from accounts without write access
- **THEN** the answer carries the collaborator's comment and states that two comments were left out

#### Scenario: Body from an outsider

- **WHEN** the issue itself was opened by an account without write access
- **THEN** the answer carries the title, says the body was left out and why, and still lists labels and state

### Requirement: An agent opens an issue

The system SHALL let a thread's agent open an issue in its project's repository
with a title, a body and optional labels, acting as the thread's owner with a
credential capped by the owner's own access. The issue SHALL carry a visible
line naming funny and the owner. The system SHALL answer with the issue's number
and link, and SHALL record the write in the owner's activities with the thread
that asked.

#### Scenario: Issue opened

- **WHEN** an agent opens an issue with a title and a body
- **THEN** the issue exists in the repository, its body ends with the line naming funny and the owner, and the agent receives its number and link

#### Scenario: Owner cannot write to the repository

- **WHEN** the thread's owner has no write access to the repository
- **THEN** no issue is opened and the agent is told the owner lacks access

#### Scenario: No credential for the repository

- **WHEN** the deployment's GitHub App is not installed on the repository
- **THEN** no issue is opened and the agent is told to ask a member to install it

### Requirement: An agent comments on, relabels, links and closes an issue

The system SHALL let a thread's agent comment on an issue, add and remove its
labels, add and remove an issue that blocks it, and close or reopen it. Closing
SHALL take a reason (`completed` or `not planned`) and a comment that is posted
with it. A tracker without dependencies SHALL refuse a blocker change with a
message that says so.

#### Scenario: Close with a reason

- **WHEN** an agent closes issue 74 as completed with a comment
- **THEN** the comment is posted and the issue is closed as completed

#### Scenario: Unblock

- **WHEN** an agent removes issue 10 as a blocker of issue 13
- **THEN** issue 13 no longer lists issue 10 as a blocker

### Requirement: The factory's own labels and running work are protected

The system SHALL refuse a label change that adds or removes a label the factory
manages (its ready label, its on-hold label, a lane's label), and SHALL tell the
agent which factory tool does that. The system SHALL refuse to close an issue
that has a factory run that has not ended.

#### Scenario: Ready label

- **WHEN** an agent tries to add the factory's ready label to an issue
- **THEN** the change is refused and the agent is told to send the issue to the factory instead

#### Scenario: Issue with a live run

- **WHEN** an agent tries to close an issue whose run is still in progress
- **THEN** the issue stays open and the agent is told to stop the run first

### Requirement: Access is decided on the server from the stored thread

The system SHALL decide every issue tool call on the server from the stored
thread and its owner, never from what the agent sends. The tools SHALL act only
on the repository of the thread's own project. The system SHALL refuse them from
a sandbox thread, a read-only thread, a scratch thread and a thread the factory
started. The system SHALL refuse every call that writes from a thread shared for
steering.

#### Scenario: Another project's repository

- **WHEN** an agent names an issue of a repository that is not its project's
- **THEN** the call has no way to name it: the repository is always the project's

#### Scenario: Thread shared for steering

- **WHEN** an agent in a thread shared for steering asks to open an issue
- **THEN** the call is refused, and the listing still works

#### Scenario: Factory thread

- **WHEN** the thread implementing a factory run calls an issue tool
- **THEN** the call is refused

### Requirement: Writes are bounded

The system SHALL bound the issue writes one thread makes in an hour and the
issues one thread opens in an hour, and SHALL refuse a call past the bound with
a message that states it and when it lifts.

#### Scenario: Past the bound

- **WHEN** a thread has opened the maximum number of issues in the last hour and asks to open another
- **THEN** no issue is opened and the agent is told the limit and when it can open one again

### Requirement: An orchestrator thread is offered the issue tools

The system SHALL offer the issue tools to a thread with the Orchestrator tool
policy, alongside the thread and factory tools it already has.

#### Scenario: Orchestrator opens an issue

- **WHEN** an agent in an orchestrator thread opens an issue
- **THEN** the call is not refused by the tool policy
