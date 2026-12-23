# Spec Delta

## Purpose

Lets any funny user connect their own GitHub account through the deployment's GitHub App with as few steps as possible, so that sandboxes, the issue factory and the issue tools work without a personal access token.

## ADDED Requirements

### Requirement: Connecting GitHub is one guided trip

funny SHALL offer one Connect GitHub action that performs every step still missing for the user: creating the App (admins, on a server without one), installing it on the repositories they choose, and authorizing their account. The user SHALL NOT have to create, copy or paste a token, a key or an App name, and SHALL end on the page they started from.

#### Scenario: First admin on a new server

- **WHEN** an admin without a personal access token clicks Connect GitHub on a server without an App, confirms the App and picks repositories on GitHub
- **THEN** they return to the page they started from, the App is connected and installed, and their account is connected, with nothing typed in funny

#### Scenario: Another user on a server with an App

- **WHEN** a user who is not an admin clicks Connect GitHub and the App already covers their repository
- **THEN** they only authorize the App on GitHub and return connected

#### Scenario: Leaving halfway

- **WHEN** the user cancels on GitHub or closes the page after the App was created
- **THEN** funny keeps the steps that were completed, and Connect GitHub continues with the next one

### Requirement: The connection is offered where it is needed

funny SHALL offer Connect GitHub where a user chooses a sandbox for a GitHub project, turns on the issue factory, or sees in a thread that GitHub is not available, and SHALL show only the next step that user can take.

#### Scenario: From a thread

- **WHEN** a sandbox thread has no GitHub access and its owner connects from the thread's card
- **THEN** they return to that thread, and its next message runs with GitHub access

#### Scenario: No App and not an admin

- **WHEN** a user who is not an admin needs GitHub on a server without an App
- **THEN** funny says that an admin must connect it, and offers no action that would be refused

#### Scenario: Repository not covered

- **WHEN** a connected user's App cannot reach the project's repository
- **THEN** funny offers to choose repositories on GitHub, without saying whether the repository exists

#### Scenario: An organization owner must approve

- **WHEN** the user may only request the installation on an organization
- **THEN** funny says that it waits for an owner's approval, and becomes ready once the App reaches the repository

### Requirement: A connection belongs to the user who started it

funny SHALL complete a connection only in the session of the user who started it, once, and within ten minutes. It SHALL NOT trust an installation identifier or an authorization code that arrives without a request this server started.

#### Scenario: A link started by someone else

- **WHEN** a signed-in user opens a GitHub return that another user started
- **THEN** funny refuses it, stores nothing for either user, and audits it

#### Scenario: Replayed or expired return

- **WHEN** a return is used twice or after ten minutes
- **THEN** funny refuses it and offers to start again

#### Scenario: A return address outside funny

- **WHEN** a connection is started with a return address that is not a path of this funny
- **THEN** funny ignores it and returns the user to the GitHub settings page

### Requirement: The connection decides the user's own access

funny SHALL cap an App token by the access of the user it acts for, read with that user's project token when they own the project, their GitHub connection, or their personal access token. It SHALL NOT use another user's credential.

#### Scenario: Without a personal access token

- **WHEN** a connected user with write access and no personal access token starts a sandbox thread on a covered repository
- **THEN** the sandbox receives a token for that repository with write access

#### Scenario: Read-only access

- **WHEN** the connected user can only read the repository
- **THEN** the sandbox receives a read-only token

#### Scenario: Personal access token kept

- **WHEN** a user has a personal access token and no connection
- **THEN** their sandboxes and factory work as before

### Requirement: The connection's credentials stay on the server

The user's GitHub credentials and the App's client secret SHALL be encrypted at rest, and SHALL NOT be returned by an API, logged, or sent to any runner.

#### Scenario: A runner asks for GitHub credentials

- **WHEN** any runner asks for its user's GitHub token and the user has only a connection
- **THEN** it receives no credential of the connection

### Requirement: A connection renews itself and ends cleanly

funny SHALL renew a connection without the user while GitHub allows it, including with several server processes. When GitHub ends it, funny SHALL ask the user to authorize again. Disconnecting, deleting the user, and disconnecting or replacing the App SHALL delete it.

#### Scenario: Two processes renew at once

- **WHEN** two server processes need an expired access token at the same time
- **THEN** one renewal is sent to GitHub and both use its result

#### Scenario: GitHub is unreachable

- **WHEN** a renewal fails because GitHub cannot be reached
- **THEN** the connection is kept and tried again on the next use

#### Scenario: Revoked on GitHub

- **WHEN** the user revokes the App on GitHub
- **THEN** funny stops using the connection and shows Connect GitHub again

#### Scenario: The user disconnects

- **WHEN** a user disconnects GitHub in funny
- **THEN** their stored credentials are deleted, and other users' connections are not affected
