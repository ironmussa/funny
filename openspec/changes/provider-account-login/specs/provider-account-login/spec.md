# Spec Delta

## Purpose

Lets a user see, sign in to, sign out of and enable the Claude, Codex and Grok accounts their runner uses, from funny's settings.

## ADDED Requirements

### Requirement: Account state

The system SHALL show, for Claude, Codex and Grok, whether the runner's CLI is signed in, signed out, configured by an API key or token, not installed, or unknown. It MUST NOT report signed in only because a credential file or an executable exists.

#### Scenario: Signed-in account

- **WHEN** the user opens Settings > Providers and the CLI reports a session
- **THEN** the row shows signed in, with the account email and plan when the CLI reports them

#### Scenario: Credential from the environment

- **WHEN** the runner has an API key or token for the provider and no session
- **THEN** the row shows that it is configured by a key and offers no sign-out

### Requirement: Installing a missing provider

The row of a provider that is not installed on the runner SHALL offer to install it, and SHALL show the resulting state without a page reload, also when the install dialog is closed before the install ends.

#### Scenario: Dialog closed during the install

- **WHEN** the user closes the dialog while the runner installs the provider
- **THEN** the row shows that it is installing, and then offers to sign in

### Requirement: Device code sign-in

For Codex and Grok the system SHALL show a verification link and a one-time code to enter on the provider's page, and SHALL update the account state when the provider confirms.

#### Scenario: Successful sign-in

- **WHEN** the user starts a Codex or Grok sign-in and enters the code on the provider's page
- **THEN** the dialog reports success and the row shows signed in, without a terminal

### Requirement: Claude sign-in with a returned code

For Claude the system SHALL show an authorization link and accept the code the provider's page returns.

#### Scenario: Correct code

- **WHEN** the user authorizes on the page and submits the returned code
- **THEN** the dialog reports success

#### Scenario: Wrong code

- **WHEN** the user submits a code the provider rejects
- **THEN** the dialog shows an error and offers to start again

### Requirement: A sign-in attempt ends

The system SHALL allow one active attempt per account and MUST end an attempt on success, failure, cancellation or expiry, leaving no process running.

#### Scenario: Dialog cancelled

- **WHEN** the user cancels or closes the dialog during an attempt
- **THEN** the attempt is cancelled and its process stops

### Requirement: Sign-out

The system SHALL sign out only after a confirmation that says other tools sharing the runner's login are signed out too, and that running agents of the provider may fail.

#### Scenario: Confirmed sign-out

- **WHEN** the user confirms
- **THEN** the CLI's session is removed and the row shows the resulting state

### Requirement: Claude profiles

Each Claude agent execution profile SHALL have its own account state, sign-in and sign-out. The runner MUST take the profile's directory from the stored profile, never from a path the browser sends.

#### Scenario: Signing out one profile

- **WHEN** the user signs out a profile
- **THEN** the default account and the other profiles stay signed in

### Requirement: Own runner only

Account actions MUST reach only the requesting user's runner: the project's runner when started from a project, else the user's default runner. No agent tool SHALL start, answer or end a sign-in or sign-out.

#### Scenario: Runner offline

- **WHEN** that runner is offline
- **THEN** the action fails with that reason and no other runner is used

### Requirement: Secrets of a sign-in

The link, the one-time code and the pasted code MUST NOT be stored in the database or written to logs or telemetry.

#### Scenario: Logs after a sign-in

- **WHEN** a sign-in ends
- **THEN** logs record provider and outcome only

### Requirement: Enable and disable

The user SHALL be able to enable and disable each of the three providers, and the choice SHALL survive a runner restart. A disabled provider MUST NOT be offered for new threads. The system MUST NOT run a thread of a disabled provider on a different provider.

#### Scenario: Existing thread

- **WHEN** a thread's provider is disabled and the user sends a message
- **THEN** the thread runs on that same provider, or the start fails with a visible reason
