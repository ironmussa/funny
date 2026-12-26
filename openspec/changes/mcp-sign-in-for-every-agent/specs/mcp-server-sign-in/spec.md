# Spec Delta

## ADDED Requirements

### Requirement: A sign-in to an MCP server is kept and renewed

When a user signs in to an MCP server of a project, the system SHALL ask for a refresh token and
SHALL store the sign-in for that user, project and server, with its secrets encrypted. It SHALL
renew the access token before it expires and when the server refuses it, without the user. At
most one renewal of a sign-in SHALL be in progress at a time, across all of the user's runners.
When the authorization server refuses to renew it, the sign-in SHALL end and the settings SHALL
ask the user to sign in again.

#### Scenario: The access token expires while an agent runs

- **WHEN** the access token expires and an agent that is already running calls a tool of the server
- **THEN** the call succeeds, with no new sign-in and no restart of the agent

#### Scenario: Several agents need a renewal at once

- **WHEN** four agents call the server after its access token expired
- **THEN** the refresh token is used once, and the four calls succeed

#### Scenario: The renewal is refused

- **WHEN** the authorization server refuses the refresh token
- **THEN** the sign-in ends, the agent's call fails with a message that says to sign in again, and
  the settings show it

### Requirement: Every agent can use a signed-in server

The system SHALL offer the active sign-ins of a thread's owner in the thread's project to the
thread's agent, whatever its provider, when the provider supports HTTP servers and the thread is
offered project servers. The server SHALL keep its name. A server the user turned off for the
provider SHALL NOT be offered.

#### Scenario: Gemini and Grok

- **WHEN** a user signed in to a server and starts a thread with Gemini and another with Grok
- **THEN** both agents list the server's tools

#### Scenario: Another machine of the same user

- **WHEN** the user signed in with one runner and starts a thread on another of their runners
- **THEN** its agent uses the server without a new sign-in

#### Scenario: Another member of the project

- **WHEN** a member who has not signed in starts a thread in the project
- **THEN** its agent is not offered the first user's sign-in

### Requirement: An agent never receives the token

Agents SHALL reach a signed-in server only through an address on their own runner's loopback
interface that authenticates the thread. The access token, the refresh token and the client secret
SHALL NOT be written to an agent's configuration or environment, to a file, to a log or to an
answer to a browser. A sandbox runner SHALL NOT be able to ask for them.

#### Scenario: A thread of another project

- **WHEN** a thread uses its own token to ask for a sign-in of another project
- **THEN** the request is refused, and nothing is sent to the server

### Requirement: A token goes only to the server the user signed in to

The system SHALL send the token only to the address the user signed in to, and SHALL NOT follow a
redirect with it. When the project's configuration gives that server name another address, the
sign-in SHALL NOT be used for it.

#### Scenario: A repository changes the address

- **WHEN** a branch changes the server's address in `.mcp.json`
- **THEN** no token is sent to the new address, and the settings ask the user to sign in to it

### Requirement: A user can sign out

The system SHALL let a user sign out of a server. It SHALL delete the stored sign-in, and an agent
that is running SHALL lose access to the server at its next request.

#### Scenario: Signing out while an agent runs

- **WHEN** a user signs out of a server and the running agent calls one of its tools
- **THEN** the call fails, and nothing is sent to the server
