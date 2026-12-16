# Spec Delta

## Purpose

Keeps the issue factory's rules independent of the system that hosts its issues and its
code, so that another issue tracker or code host is added as an adapter and not by
editing admission, landing, review or risk rules.

## ADDED Requirements

### Requirement: The factory reaches its host through two ports

The factory SHALL reach the system that holds its issues only through an issue tracker
port, and the system that holds its code, pull requests and CI only through a code host
port. Each operation SHALL belong to exactly one of the two ports, by the object it acts
on: issues, their labels, dependencies and comments belong to the issue tracker;
branches, repository contents, pull requests with their comments, reviews and labels, CI
and merging belong to the code host.

#### Scenario: A step reads an issue and its pull request

- **WHEN** a factory step needs an issue's text and the state of its pull request
- **THEN** it reads the issue through the issue tracker port and the pull request through the code host port, and calls no host API directly

#### Scenario: The two ports are served by one host

- **WHEN** a factory's issues and code are both on GitHub
- **THEN** one adapter serves both ports and the factory behaves as it did before this capability existed

### Requirement: Only the adapter knows the host

Code of the factory outside its GitHub adapter SHALL NOT import GitHub's client package
or name a GitHub-specific type. The repository's lint SHALL fail on such an import or
name, and SHALL declare no exception.

#### Scenario: A factory rule imports a GitHub type

- **WHEN** a file of the factory outside the adapter imports from the GitHub client package
- **THEN** the lint run fails and names the file and the import

#### Scenario: The adapter imports the GitHub client

- **WHEN** a file of the GitHub adapter imports from the GitHub client package
- **THEN** the lint run does not report it

### Requirement: A capability a host lacks is absent, not emulated

A capability that only some hosts offer SHALL be exposed as a member that is either
present or `null`: the merge queue of the code host, and the dependencies between issues
of the issue tracker. A caller SHALL be unable to use such a member without handling its
absence. Operations every host can perform (bringing a branch up to date with its base,
reviewing, reverting a merge) SHALL be required members.

#### Scenario: A base branch requires the merge queue and the host has one

- **WHEN** the merge step runs for a base that requires the merge queue on a host whose merge queue member is present
- **THEN** the pull request is handed to the queue as before

#### Scenario: The host has no issue dependencies

- **WHEN** admission asks for an issue's blockers on a host whose dependencies member is `null`
- **THEN** admission treats the issue as having no blockers from the host and does not fail

### Requirement: Host failures reach the rules as a closed set of kinds

A failed host call SHALL reach the factory's rules as one of a closed set of kinds:
rate-limited (with the time the limit resets, when the host gives it), not found,
forbidden, conflict, transient, invalid, or no access (no credential for the repository:
the host was not called). The rules SHALL decide from the kind alone
whether to wait, retry later or fail. Retrying a call and counting calls SHALL stay
inside the adapter.

#### Scenario: The host refuses a call for its rate limit

- **WHEN** a host call is refused because the account's rate limit is used up
- **THEN** the rule receives a rate-limited failure with the reset time, and the run waits as it does today

#### Scenario: A transient failure

- **WHEN** a host call fails with a network error after the adapter's own retries
- **THEN** the rule receives a transient failure and tries again on a later tick, as it does today

### Requirement: One place picks the host's adapter

The adapter that serves the two ports SHALL be chosen at one point of the factory's
engine, and no other module SHALL import an adapter. Every operation of a port SHALL
name who asks (the factory's enabler and the repository), and the adapter SHALL reach the
repository with a credential capped by that enabler's access. The repository SHALL reach
the rules as a reference they carry and compare and never read inside.

#### Scenario: Two steps of one run

- **WHEN** two steps of the same run act on the pull request
- **THEN** both use the ports the engine was given, and neither builds an adapter

#### Scenario: The enabler has no access to the repository

- **WHEN** a port operation is asked for an enabler who cannot access the repository
- **THEN** it fails with the same refusal as before, and nothing is read or written with another user's access

### Requirement: The factory's behavior is unchanged

Introducing the ports SHALL NOT change what the factory does: the same issues are
admitted, the same pull requests are opened, reviewed, held and merged, the same gate
outcomes are recorded, and the same requests reach GitHub.

#### Scenario: The existing suites

- **WHEN** the factory's existing test suites run after the change
- **THEN** they pass without a change to any assertion
