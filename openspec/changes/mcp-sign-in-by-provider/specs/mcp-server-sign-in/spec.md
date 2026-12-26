# Spec Delta

## ADDED Requirements

### Requirement: A sign-in to an MCP server lasts beyond its access token

When a user signs in to an MCP server of a Claude project from funny, the system SHALL run the
sign-in of the Claude Code executable on that user's runner, with the project's Claude profile,
so that Claude Code stores and renews the tokens. The system SHALL NOT write the access token
into the server's configuration, and SHALL NOT store or log a token, an authorization code or a
sign-in state.

#### Scenario: The access token expires

- **WHEN** a user signed in, the access token expired and the server gave a refresh token
- **THEN** the next thread uses the server without a new sign-in

#### Scenario: A thread in a worktree

- **WHEN** a user signed in from the project's settings and starts a thread in a worktree
- **THEN** its agent uses the server with that sign-in

#### Scenario: A header from an earlier sign-in

- **WHEN** the server's entry in the user's configuration has a fixed `Authorization` header and
  the user signs in
- **THEN** the header is removed, the entry's other headers stay, and a failed sign-in puts the
  header back

### Requirement: A sign-in can end when the runner is another machine

The system SHALL let the user finish a sign-in by giving the address the browser was sent back
to. It SHALL accept only an address whose origin, path and state are those of that user's sign-in
in progress. A sign-in SHALL end after ten minutes or when the user cancels it, and no process of
it SHALL remain.

#### Scenario: A remote runner

- **WHEN** the browser cannot load the return address and the user pastes it into funny
- **THEN** the sign-in ends and the server is shown as connected

#### Scenario: An address of another sign-in

- **WHEN** the pasted address has another state
- **THEN** it is refused, and the sign-in keeps waiting

### Requirement: The user confirms a sign-in page on another host

When the sign-in page is not on the MCP server's host, the system SHALL show both hosts and SHALL
open the page only after the user agrees.

#### Scenario: A server that points to another site

- **WHEN** a server on `mcp.example.com` sends the user to `login.example.org`
- **THEN** funny names both hosts and opens nothing until the user agrees
