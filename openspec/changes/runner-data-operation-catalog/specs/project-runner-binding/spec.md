# Spec Delta

## MODIFIED Requirements

### Requirement: Project-scoped data channel authorization

Every data operation a runner performs against the server SHALL be authorized against the runner's project assignments in addition to its owner. Operations that reference a thread, project, session, queue entry, comment or tool call belonging to a project the runner is not authorized for SHALL be rejected. Listing operations SHALL return only items from authorized projects.

Every data operation the server serves SHALL declare, in the same place it is declared, the scope rule its requests are checked against and whether a sandbox runner may send it. An operation without a declared scope rule SHALL NOT be served, and a request naming an operation the server does not declare SHALL be refused. A listing operation SHALL NOT be served unless the server declares how its items are filtered to authorized projects.

#### Scenario: Reading another project's thread

- **WHEN** dedicated runner X requests messages of a thread belonging to project Y, both owned by the same user, and X is not authorized for Y
- **THEN** the server rejects the operation and records an audit event

#### Scenario: Listing threads

- **WHEN** a dedicated runner lists threads
- **THEN** only threads of its authorized projects are returned

#### Scenario: An operation is added without a scope rule

- **WHEN** a new data operation is declared without a scope rule, or a listing operation without a filter of its items
- **THEN** the server is not built, and no runner can call that operation

#### Scenario: Declaring operations in one place does not change who may ask what

- **WHEN** each existing data operation is sent by a general runner, a dedicated runner and a sandbox runner, for a thread and project in and out of the runner's scope
- **THEN** each request is allowed or refused exactly as before the operations were declared in one place, with the same audit record
