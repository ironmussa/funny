# Spec Delta

## REMOVED Requirements

### Requirement: Runner resolution requires an authenticated user

**Reason**: its exception for the MCP OAuth callback goes away with the callback itself.
**Migration**: replaced by "Every runner request has an authenticated user", which has no exception.

## ADDED Requirements

### Requirement: Every runner request has an authenticated user

Selecting a runner for a user-initiated request MUST require the authenticated
user's identity. There MUST be no resolution path that, lacking a user, returns
a runner, and no request MAY be routed to a runner without an authenticated user.

#### Scenario: An OAuth redirect does not reach a runner

- **WHEN** a browser is sent to the former MCP OAuth callback path without a session
- **THEN** the server answers that the path does not exist
- **AND** no runner is selected or contacted

#### Scenario: Missing user is rejected, not widened

- **WHEN** a forwarded request arrives without an authenticated user
- **THEN** the server rejects it as unauthorized
- **AND** no runner is selected or contacted
