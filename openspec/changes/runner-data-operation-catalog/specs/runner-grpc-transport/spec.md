# Spec Delta

## MODIFIED Requirements

### Requirement: Explicit operation lifecycle

Every operation SHALL have a typed request and outcome, a deadline, and explicit cancellation behavior. The server and runner SHALL enforce configured message-size and concurrency limits and SHALL propagate cancellation to work that is still in progress.

The server SHALL check every runner data operation's request against the shape declared for that operation before it authorizes or executes it. A request that does not match SHALL be refused with a typed invalid-argument outcome that is not retryable, SHALL NOT be authorized, executed or recorded as an accepted mutation, and SHALL NOT end the operations stream. Authorization and execution SHALL read the same checked request.

#### Scenario: Operation exceeds its deadline

- **WHEN** an operation does not complete before its declared or server-imposed deadline
- **THEN** the caller SHALL receive a deadline-exceeded outcome
- **AND** the callee SHALL stop associated work when cancellation is supported

#### Scenario: Caller abandons a tunnel

- **WHEN** the caller cancels a tunneled HTTP request before completion
- **THEN** cancellation SHALL propagate to the runner-side request
- **AND** buffered response data for that request SHALL be released

#### Scenario: Oversized message

- **WHEN** a peer sends a message larger than the negotiated or configured maximum
- **THEN** the transport SHALL reject the message with a typed resource-exhausted outcome without terminating unrelated communication classes

#### Scenario: Malformed data operation

- **WHEN** a runner sends a data operation whose request lacks a field its declared shape requires, or carries a field of the wrong type
- **THEN** the server SHALL answer with an invalid-argument outcome that is not retryable
- **AND** no ownership or scope check, handler or idempotency record SHALL run for it
- **AND** the runner's other operations on the same stream SHALL continue

#### Scenario: Requests a current runner sends are accepted

- **WHEN** a runner of the same release sends any data operation as it does today, including the values proto3 omits when they equal their default
- **THEN** the server SHALL accept the request and answer it as before the check was added
